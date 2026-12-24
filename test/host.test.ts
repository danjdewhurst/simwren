import { peer } from "./room-peer.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMatchHost } from "../src/host.ts";
import { demo, launch } from "../examples/host/demo.ts";

function worker() {
  let start!: (endpoint: number) => void;
  let fail!: (cause: unknown) => void;
  let exit!: () => void;
  const ready = new Promise<number>((resolve, reject) => {
    start = resolve;
    fail = reject;
  });
  const exited = new Promise<void>(resolve => {
    exit = resolve;
  });
  let stops = 0;
  return {
    ready,
    exited,
    start,
    fail,
    exit,
    stop() {
      stops++;
    },
    get stops() {
      return stops;
    },
  };
}

test("reserve once, drain pending and active matches, and wait for confirmed exit", async () => {
  const child = worker();
  let count = 0;
  const host = createMatchHost({
    capacity: 1,
    timeoutMs: 1000,
    launch: () => {
      count++;
      return child;
    },
  });
  const pending = host.allocate("a");
  assert.equal(host.allocate("a"), pending);
  await assert.rejects(host.allocate("b"), { code: "capacity" });
  let finished = false;
  const drained = host.drain().then(() => {
    finished = true;
  });
  await assert.rejects(host.allocate("b"), { code: "draining" });
  child.start(12);
  const lease = await pending;
  assert.equal(await host.allocate("a"), lease);
  assert.equal(count, 1);
  assert.equal(child.stops, 0);
  const done = lease.release();
  assert.equal(lease.release(), done);
  assert.equal(child.stops, 1);
  assert.equal(host.size, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  child.exit();
  await drained;
  assert.equal(host.size, 0);
});

test("timeout fences late readiness and stale releases across retries", async () => {
  let child = worker();
  const host = createMatchHost({ capacity: 1, timeoutMs: 15, launch: () => child });
  await assert.rejects(host.allocate("a"), { code: "timeout" });
  child.start(1);
  await assert.rejects(host.allocate("a"), { code: "stopping" });
  await assert.rejects(host.allocate("b"), { code: "capacity" });
  assert.equal(child.stops, 1);
  child.exit();
  await child.exited;
  child = worker();
  child.start(2);
  const lease = await host.allocate("a");
  assert.equal(lease.endpoint, 2);
  child.exit();
  await lease.exited;
  child = worker();
  child.start(3);
  const next = await host.allocate("a");
  await lease.release();
  assert.equal(child.stops, 0);
  assert.equal(next.endpoint, 3);
  child.exit();
  await host.drain();
});

test("spawn errors, crash before readiness and failed health probes permit safe retries", async () => {
  const child = worker();
  let attempts = 0;
  const host = createMatchHost({
    capacity: 1,
    timeoutMs: 1000,
    launch: () => {
      if (++attempts === 1) throw new Error("spawn");
      if (attempts === 2) return { ...worker(), exited: Promise.resolve() };
      return child;
    },
  });
  for (let i = 0; i < 2; i++) await assert.rejects(host.allocate("a"), { code: "launch" });
  child.fail(new Error("probe"));
  await assert.rejects(host.allocate("a"), { code: "launch" });
  assert.equal(child.stops, 1);
  child.exit();
  await host.drain();
});

test("reject invalid limits and IDs before launch", async () => {
  const options = { capacity: 1, timeoutMs: 100, launch: worker };
  for (const value of [0, -1, 1.5, Infinity, NaN]) {
    assert.throws(() => createMatchHost({ ...options, capacity: value }), RangeError);
    assert.throws(() => createMatchHost({ ...options, timeoutMs: value }), RangeError);
  }
  assert.throws(() => createMatchHost({ ...options, timeoutMs: 2147483648 }), RangeError);
  const host = createMatchHost(options);
  for (const id of [" ", "x".repeat(129)]) await assert.rejects(host.allocate(id), RangeError);
  assert.equal(host.size, 0);
});

test("real workers expire idle, end an expired invite and scale to three and back under load", {
  timeout: 90000,
}, async () => {
  async function idle() {
    const host = createMatchHost({ capacity: 1, timeoutMs: 20000, launch: () => launch(1000) });
    const lease = await host.allocate("idle");
    await lease.exited;
    assert.equal(host.size, 0);
  }
  // A worker reports invite expiry before it shuts down.
  async function expired() {
    const host = createMatchHost({ capacity: 1, timeoutMs: 20000, launch: () => launch(30000, 500) });
    const lease = await host.allocate("waiting");
    try {
      const client = peer(`ws://127.0.0.1:${lease.endpoint}/play`, { type: "create" });
      await client.until(frame => frame.phase === "waiting");
      assert.equal(await client.closed, 4003);
      await lease.exited;
    } finally {
      await lease.release();
    }
  }
  // These two workers mostly wait, so they share the time of the load.
  const [report] = await Promise.all([demo(), idle(), expired()]);
  assert.deepEqual(report, { capacity: 3, sizes: [3, 0, 3, 0, 3, 0], matches: 9, rejected: 3 });
});

test("a launch that blocks past its deadline cannot win the timer race", async () => {
  const child = worker();
  const host = createMatchHost({
    capacity: 1,
    timeoutMs: 5,
    launch: () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
      child.start(1);
      return child;
    },
  });
  await assert.rejects(host.allocate("slow"), { code: "timeout" });
  assert.equal(child.stops, 1);
  child.exit();
  await host.drain();
});
