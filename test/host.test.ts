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
  const drained = host.drain();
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

test("real workers expire idle and scale to three and back under load", { timeout: 90000 }, async () => {
  const host = createMatchHost({ capacity: 1, timeoutMs: 20000, launch: () => launch(1000) });
  const lease = await host.allocate("idle");
  await lease.exited;
  assert.equal(host.size, 0);
  assert.deepEqual(await demo(), { capacity: 3, sizes: [3, 0, 3, 0, 3, 0], matches: 9, rejected: 3 });
});
