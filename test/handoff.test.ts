import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import childProcess, { type ForkOptions } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test, { type TestContext } from "node:test";
import { startCandidate } from "../examples/host/demo.ts";
import { reconcile, takeOver, type Ticket } from "../examples/host/handoff.ts";
import { rewards, rewardsHost } from "./recovery-host.ts";
import { closePeers, peer } from "./room-peer.ts";
import { bounded, directory, poll } from "./save-fixtures.ts";

// A candidate starts with an empty environment, so it compiled every module again. Share the cache of this run.
const { fork } = childProcess;
const { NODE_COMPILE_CACHE } = process.env;
Object.assign(childProcess, {
  fork: (worker: URL, args: string[], options: ForkOptions) =>
    fork(worker, args, { ...options, env: { ...options.env, NODE_COMPILE_CACHE } }),
});
syncBuiltinESMExports();

async function setup(t: TestContext, revision?: string) {
  const path = directory();
  t.after(closePeers);
  async function launch(ticket?: Ticket, revision?: string) {
    const host = await startCandidate(new URL("./recovery-host.ts", import.meta.url), path, ticket, revision);
    t.after(host.kill);
    return host;
  }
  const host = await launch(undefined, revision);
  const a = peer<number>(host.url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  assert(a.seat.invite);
  const b = peer<number>(host.url, { type: "join", invite: a.seat.invite });
  await a.until(f => f.phase === "playing");
  a.send(1);
  await a.until(f => f.state === 1 && f.ack === 1);
  const acknowledged = a.frame.tick;
  await b.until(f => f.tick >= acknowledged && f.state === 0);
  return { host, launch, a, b, path };
}

test("controlled transfer preserves private seats and acknowledged rewards", bounded, async t => {
  const { host, launch, a, b } = await setup(t);
  await host.command("drain");
  assert.equal(await peer(host.url, { type: "create" }).closed, 4011);
  const start = performance.now();
  const ticket = await host.command("release");
  const next = await launch(ticket);
  const first = peer<number>(next.url, { type: "resume", token: a.seat.token });
  const restored = await first.until(f => f.phase === "paused");
  assert.equal(restored.slot, 0);
  assert.equal(restored.tick, ticket.tick);
  assert.equal(restored.state, 1);
  const second = peer<number>(next.url, { type: "resume", token: b.seat.token });
  await first.until(f => f.tick > ticket.tick);
  t.diagnostic("Release request to first resumed tick: " + Math.round(performance.now() - start) + " ms");
  await second.until(f => f.slot === 1 && f.state === 0);
  assert.equal(await peer(next.url, { type: "resume", token: a.seat.token }).closed, 4003);
  first.send(1);
  await first.until(f => f.ack === 1);
  assert.equal(first.frame.state, 1);
  first.send(2);
  second.send(1);
  await first.until(f => f.state === 2);
  await second.until(f => f.state === 1);
  const end = await next.command("release");
  let baseline = rewards.initial();
  for (let i = 0; i < end.tick; i++)
    baseline = rewards.step(baseline, i === 0 ? [1, null] : i === 1 ? [2, 1] : [null, null]);
  assert.deepEqual([first.frame.state, second.frame.state], baseline);
});

test("interrupted drain, failed candidate, crash and rollback fence stale owners", bounded, async t => {
  const { host, launch, a, b, path } = await setup(t);
  const ticket = await host.command("drain");
  await assert.rejects(launch(ticket), /refused/);
  await host.kill();
  await assert.rejects(launch(ticket, "rewards-v2"), /refused/);
  for (const tick of [-1, Number.MAX_SAFE_INTEGER])
    await assert.rejects(
      takeOver(path, { ...ticket, tick }, () => rewardsHost(path)).then(worker => worker.release()),
      tick < 0 ? /Invalid transfer tick/ : /Missing or stale match/,
    );
  const next = await launch(ticket);
  const rollback = await next.command("drain");
  const resumed = peer<number>(next.url, { type: "resume", token: a.seat.token });
  await resumed.until(f => f.phase === "paused");
  await next.kill();
  await assert.rejects(launch(ticket), /refused/);
  const previous = await launch(rollback);
  const first = peer<number>(previous.url, { type: "resume", token: resumed.seat.token });
  await first.until(f => f.state === 1);
  const second = peer<number>(previous.url, { type: "resume", token: b.seat.token });
  await second.until(f => f.phase === "playing" && f.state === 0);
  await previous.command("release");
});

test("lost release and readiness responses recover only the current generation", bounded, async t => {
  const { host, launch, a, path } = await setup(t);
  const pending = await host.command("drain");
  await host.command("release");
  assert.deepEqual(reconcile(path, pending), pending);
  const candidate = await launch(pending);
  assert.throws(() => reconcile(path, pending), /locked/);
  await candidate.kill();
  const current = reconcile(path, pending);
  assert.equal(current.generation, pending.generation + 1);
  const replacement = await launch(current);
  const seat = peer<number>(replacement.url, { type: "resume", token: a.seat.token });
  await seat.until(f => f.state === 1 && f.phase === "paused");
  await replacement.command("release");
  assert.throws(() => reconcile(path, pending), /generation/);
});

test("a paused creator without a checkpoint cannot release the only match", bounded, async t => {
  const path = directory();
  const host = await startCandidate(
    new URL("./recovery-host.ts", import.meta.url),
    path,
    undefined,
    "pause-test",
  );
  t.after(host.kill);
  const a = peer(host.url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  a.socket.terminate();
  await a.closed;
  await poll(() => existsSync(path + ".paused"));
  await assert.rejects(host.command("release"), /refused/);
  const back = peer(host.url, { type: "resume", token: a.seat.token });
  await back.until(f => f.phase === "waiting");
  assert(a.seat.invite);
  const b = peer(host.url, { type: "join", invite: a.seat.invite });
  await b.until(f => f.tick > 0);
  await host.command("release");
});

test("readiness timeout waits for the exclusive owner to exit", bounded, async t => {
  const { host, launch, path } = await setup(t);
  const ticket = await host.command("release");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rejected = assert.rejects(launch(ticket, "drop-ready"), /timed out/);
  await poll(() => existsSync(path + ".taken"));
  assert.throws(() => reconcile(path, ticket), /locked/);
  t.mock.timers.tick(5000);
  await rejected;
  const recovered = reconcile(path, ticket);
  assert.equal(recovered.generation, ticket.generation + 1);
  const next = await launch(recovered);
  await next.command("release");
});

test("a lost drain reply leaves the live owner available for retry", bounded, async t => {
  const { host, a } = await setup(t, "drop-drain");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rejected = assert.rejects(host.command("drain"), /timed out/);
  t.mock.timers.tick(5000);
  await rejected;
  const retry = await host.command("drain");
  assert.equal(retry.roomId, a.seat.roomId);
  await host.command("release");
});
