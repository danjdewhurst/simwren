import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { Admission } from "../src/room.ts";
import { defineProject } from "../src/project.ts";
import { createRoomHost } from "../src/server/host.ts";
import { createLocalSaveStore, createProfileKey, encodeSave, profileId } from "../src/server/saves.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder, type Trace } from "../src/testing/trace.ts";
import { type Tally, tally, tallySaves } from "./save-game.ts";
import { peer } from "./room-peer.ts";
import { bounded, directory, saveFiles } from "./save-fixtures.ts";
import { serve, pair, score } from "./save-peers.ts";
import { hostProcess } from "./save-process.ts";
import { observed } from "./save-store.ts";

test("a player restores the same profile and progress in a new host process", bounded, async t => {
  const path = directory();
  const folder = join(path, "tally");
  const first = await hostProcess(t, path);
  const { a, b } = await pair(first.url);
  const alice = a.seat.profile;
  const bob = b.seat.profile;
  assert(alice && bob && alice !== bob);
  assert.notEqual(alice, a.seat.token);
  await score(a, 2);
  await score(b, 1);
  await first.saves(saved => saved.some(s => s.points === 2) && saved.some(s => s.points === 1));
  await first.stop();
  // The host releases its lock on a clean stop.
  assert(!existsSync(join(path, ".lock")));

  const files = saveFiles(folder);
  assert.deepEqual(files.sort(), [profileId(alice) + ".json", profileId(bob) + ".json"].sort());
  for (const file of files) {
    const text = readFileSync(join(folder, file), "utf8");
    // A file holds neither the profile key nor a seat token.
    for (const secret of [alice, bob, a.seat.token, b.seat.token]) assert(!text.includes(secret));
  }

  const second = await hostProcess(t, path);
  // The same profiles restore their own progress, even in swapped seats.
  const restored = await pair(second.url, bob, alice);
  assert.equal(restored.a.seat.profile, undefined);
  assert.equal(restored.b.seat.profile, undefined);
  assert.deepEqual(restored.a.frame.state.points, [1, 2]);
  assert.deepEqual(restored.b.frame.state.points, [1, 2]);

  // A profile with a live seat cannot enter a second room on this host.
  assert.equal(await peer(second.url, { type: "create", profile: alice }).closed, 4009);

  // A third identity starts fresh. A public profile ID is not a key.
  const intruder = createProfileKey();
  const guests = await pair(second.url, undefined, intruder);
  assert(guests.a.seat.profile);
  assert.notEqual(guests.a.seat.profile, alice);
  assert.deepEqual(guests.a.frame.state.points, [0, 0]);
  assert.equal(
    await peer(second.url, { type: "create", profile: profileId(alice) } as Admission).closed,
    4008,
  );

  // Progress continues from the restored value and survives a second restart.
  await score(restored.b, 3);
  await second.saves(saved => saved.some(s => s.points === 3));
  await second.stop();
  const third = await hostProcess(t, path);
  const again = await pair(third.url, alice, bob);
  assert.deepEqual(again.a.frame.state.points, [3, 1]);
  await third.stop();
});

test("SIGTERM with a save write still queued keeps the newest progress and exits 0", bounded, async t => {
  const path = directory();
  const host = await hostProcess(t, path, 300);
  const { a } = await pair(host.url);
  const key = a.seat.profile;
  assert(key);
  // Each write takes 300 ms, so later changes wait in the queue.
  await score(a, 4);
  assert(!host.saved.some(s => s.points === 4));
  await host.stop();
  const text = readFileSync(join(path, "tally", profileId(key) + ".json"), "utf8");
  assert.deepEqual(JSON.parse(text).progress, { points: 4 });
});

test("rejected saves stay untouched and other profiles cannot load them", bounded, async t => {
  const path = directory();
  const folder = join(path, "tally");
  const local = createLocalSaveStore(path);
  const owner = createProfileKey();
  const thief = createProfileKey();
  const broken = createProfileKey();
  const future = createProfileKey();
  const ownerText = encodeSave("tally", profileId(owner), { points: 7 });
  await local.write("tally", profileId(owner), ownerText);
  // Copy the owner's file under another profile ID. The recorded owner must match.
  copyFileSync(join(folder, profileId(owner) + ".json"), join(folder, profileId(thief) + ".json"));
  writeFileSync(join(folder, profileId(broken) + ".json"), "{not json", { mode: 0o600 });
  const futureText = JSON.stringify({ ...JSON.parse(ownerText), version: 3, profile: profileId(future) });
  writeFileSync(join(folder, profileId(future) + ".json"), futureText, { mode: 0o600 });

  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const host = createRoomHost(tally, {}, { saves: tallySaves(local) });
  const url = await serve(t, host);
  for (const [first, second] of [
    [thief, broken],
    [future, thief],
  ]) {
    const { a, b } = await pair(url, first, second);
    assert.deepEqual(a.frame.state.points, [0, 0]);
    assert.equal(a.seat.profile, undefined);
    await score(a, 2);
    await score(b, 1);
    a.socket.send(JSON.stringify({ type: "leave" }));
    await b.closed;
  }
  assert.equal(readFileSync(join(folder, profileId(thief) + ".json"), "utf8"), ownerText);
  assert.equal(readFileSync(join(folder, profileId(broken) + ".json"), "utf8"), "{not json");
  assert.equal(readFileSync(join(folder, profileId(future) + ".json"), "utf8"), futureText);
  assert(errors.length >= 4);
  for (const message of errors) {
    for (const secret of [owner, thief, broken, future, profileId(owner), profileId(thief)]) {
      assert(!message.includes(secret));
    }
  }
  // Each diagnostic names the reason, the SaveError code and a short profile ID.
  const prefix = profileId(thief).slice(0, 12);
  assert(errors.some(m => m.includes(prefix) && m.includes("another profile") && m.includes("(owner)")));
  assert(errors.some(m => m.includes(profileId(future).slice(0, 12)) && m.includes("(unsupported)")));
  assert(errors.some(m => m.includes(profileId(broken).slice(0, 12)) && m.includes("(corrupt)")));
  // The real owner still restores the original progress.
  const restored = await pair(url, owner);
  assert.deepEqual(restored.a.frame.state.points, [7, 0]);
});

test("a capture factory that ends its room gets one finish and no further step", bounded, async t => {
  const counts = { steps: 0, records: 0, finishes: 0 };
  const host = createRoomHost(
    {
      ...tally,
      step(state, inputs) {
        counts.steps++;
        return tally.step(state, inputs);
      },
    },
    {},
    {
      saves: tallySaves(createLocalSaveStore(directory())),
      capture(_initial, roomId) {
        host.rooms.close(roomId);
        return { record: () => counts.records++, finish: () => counts.finishes++ };
      },
    },
  );
  const { a, b } = await pair(await serve(t, host));
  assert.deepEqual(await Promise.all([a.closed, b.closed]), [4004, 4004]);
  await new Promise(resolve => setTimeout(resolve, tally.tickMs * 3));
  assert.deepEqual(counts, { steps: 0, records: 0, finishes: 1 });
});

test("a trace from a restored room says so and replays from its recorded state", bounded, async t => {
  const path = directory();
  const local = createLocalSaveStore(path);
  const key = createProfileKey();
  await local.write("tally", profileId(key), encodeSave("tally", profileId(key), { points: 5 }));
  const traces: Trace<Tally, number>[] = [];
  const disk = observed(local);
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves(disk.store),
      capture(initial, _roomId, start) {
        const recorder = createTraceRecorder<Tally, number>("tally", "1", initial, start);
        return { record: recorder.record, finish: () => traces.push(recorder.snapshot()) };
      },
    },
  );
  const url = await serve(t, host);
  const { a, b } = await pair(url, undefined, key);
  assert.deepEqual(a.frame.state.points, [0, 5]);
  await score(b, 7);
  await score(a, 2);
  const final = a.frame.state;
  a.socket.send(JSON.stringify({ type: "leave" }));
  await b.closed;
  await disk.until(writes => writes.some(w => w.points === 7) && writes.some(w => w.points === 2));
  const [trace] = traces;
  assert(trace);
  assert.equal(trace.restored, true);
  assert.deepEqual(trace.initialState, { points: [0, 5], steps: 0 });
  assert.deepEqual(trace.steps.at(-1)?.expectedState.points, final.points);

  // Replay starts from the recorded state and reports the restore.
  const first = replayTrace(tally, trace, "1");
  const twice = replayTrace(tally, structuredClone(trace), "1");
  assert(first.ok && twice.ok);
  assert.equal(first.restored, true);
  assert.equal(first.ticks, trace.steps.length);
  assert.deepEqual(first, twice);
  // An explicit initial state still checks tick 0.
  const restored = tallySaves(local).restore(tally.initial(), 1, { points: 5 });
  assert(replayTrace(tally, trace, "1", restored).ok);
  assert.equal(replayTrace(tally, trace, "1", tally.initial()).ok, false);
  const project = defineProject(tally, {
    gameId: "tally",
    rulesRevision: "1",
    bots: [() => 1, () => null],
    maxTicks: 1,
    done: () => true,
  });
  assert.deepEqual(project.replay(trace), first);
  // Only true marks a trace.
  assert.throws(() => replayTrace(tally, { ...trace, restored: false }, "1"), /restored/);

  // A room without restored progress records no flag.
  const fresh = await pair(url);
  await score(fresh.a, 1);
  fresh.a.socket.send(JSON.stringify({ type: "leave" }));
  await fresh.b.closed;
  assert.equal(traces[1]?.restored, undefined);
  assert.equal(replayTrace(tally, traces[1], "1").restored, undefined);
});
