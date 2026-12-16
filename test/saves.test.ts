import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import type { Admission } from "../src/room.ts";
import { createRoomHost } from "../src/server/host.ts";
import {
  createLocalSaveStore,
  createProfileKey,
  decodeSave,
  encodeSave,
  profileId,
  SaveError,
  type SaveStore,
} from "../src/server/saves.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder, type Trace } from "../src/testing/trace.ts";
import { type Points, type Tally, tally, tallySaves } from "./save-game.ts";
import { peer } from "./room-peer.ts";

const bounded = { timeout: 15_000 };
const accepts = tallySaves(createLocalSaveStore("unused")).accepts;

function directory(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "simwren-saves-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return join(path, "saves");
}

async function serve(t: TestContext, host: ReturnType<typeof createRoomHost>) {
  const { server, sockets, rooms } = host;
  t.after(async () => {
    const stopped = Promise.all([once(server, "close"), once(sockets, "close")]);
    rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await stopped;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  return "ws://127.0.0.1:" + address.port + "/play";
}

/** Admit two players to one room. Each request may carry a profile key. */
async function pair(url: string, first?: string, second?: string) {
  const a = peer<Tally>(url, { type: "create", ...(first ? { profile: first } : {}) });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  const b = peer<Tally>(url, { type: "join", invite, ...(second ? { profile: second } : {}) });
  await Promise.all([a, b].map(p => p.until(f => f.phase === "playing")));
  return { a, b };
}

/** Score one point per tick until the slot reaches the target. */
async function score(player: ReturnType<typeof peer<Tally>>, target: number) {
  const slot = player.frame.slot;
  while ((player.frame.state.points[slot] ?? 0) < target) {
    const before = player.frame.state.points[slot] ?? 0;
    player.send(1);
    await player.until(f => (f.state.points[slot] ?? 0) > before);
  }
}

/** Record every completed write and allow a test to fail writes on demand. */
function observed(store: SaveStore) {
  const writes: Points[] = [];
  const changes = new EventTarget();
  let failing = false;
  return {
    writes,
    fail(value: boolean) {
      failing = value;
    },
    async until(check: (writes: Points[]) => boolean) {
      const signal = AbortSignal.timeout(4000);
      while (!check(writes)) await once(changes, "change", { signal });
    },
    store: {
      read: key => store.read(key),
      async write(key, text) {
        if (failing) throw new Error("Disk full");
        await store.write(key, text);
        writes.push(JSON.parse(text).progress);
        changes.dispatchEvent(new Event("change"));
      },
    } satisfies SaveStore,
  };
}

function saveFiles(path: string) {
  return readdirSync(path).filter(name => name.endsWith(".json"));
}

test("the save format records the game, owner and progress and rejects other data", () => {
  const key = createProfileKey();
  const id = profileId(key);
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(profileId(key), id);
  assert.notEqual(profileId(createProfileKey()), id);
  assert.throws(() => profileId("short"), RangeError);
  const text = encodeSave("tally", id, { points: 3 });
  assert(!text.includes(key));
  assert.deepEqual(JSON.parse(text), {
    format: "simwren-save",
    version: 1,
    gameId: "tally",
    profile: id,
    progress: { points: 3 },
  });
  assert.deepEqual(decodeSave(text, "tally", id, accepts), { points: 3 });

  const rejects = (value: string, code: SaveError["code"], owner = id, game = "tally") =>
    assert.throws(
      () => decodeSave(value, game, owner, accepts),
      (error: unknown) => {
        assert(error instanceof SaveError);
        assert.equal(error.code, code);
        return true;
      },
    );
  const edit = (change: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(text), ...change });
  rejects(text.slice(0, -10), "corrupt");
  rejects("", "corrupt");
  rejects("[]", "corrupt");
  rejects("null", "corrupt");
  rejects(edit({ format: "other" }), "corrupt");
  rejects(edit({ version: 2 }), "unsupported");
  rejects(edit({ version: "1" }), "unsupported");
  rejects(edit({ extra: true }), "corrupt");
  rejects(text, "unsupported", id, "other-game");
  rejects(text, "owner", profileId(createProfileKey()));
  rejects(edit({ progress: { points: -1 } }), "progress");
  rejects(edit({ progress: { points: 1, extra: 1 } }), "progress");
  rejects(" ".repeat(1024 * 1024 + 1), "size");
  assert.throws(() => encodeSave("tally", id, { points: Number.NaN }));
  assert.throws(() => encodeSave("tally", id, { blob: "x".repeat(1024 * 1024) }), { code: "size" });
  assert.throws(() => encodeSave("tally", "../escape", { points: 1 }), RangeError);
});

test("the local store writes private files atomically and keeps the last valid save", async t => {
  const path = directory(t);
  const store = createLocalSaveStore(path);
  const id = profileId(createProfileKey());
  assert.equal(await store.read(id), undefined);
  const first = encodeSave("tally", id, { points: 1 });
  await store.write(id, first);
  assert.equal(await store.read(id), first);
  if (process.platform !== "win32") {
    assert.equal(statSync(path).mode & 0o777, 0o700);
    assert.equal(statSync(join(path, id + ".json")).mode & 0o777, 0o600);
  }
  await assert.rejects(store.read("../" + id), RangeError);
  await assert.rejects(store.write(id.toUpperCase(), first), RangeError);
  await assert.rejects(store.write(id, "x".repeat(1024 * 1024 + 1)), RangeError);

  // A crash before rename leaves only a temporary file. Reads ignore it.
  writeFileSync(join(path, `.${id}.interrupted.tmp`), '{"format":"simwren-save","vers');
  assert.equal(await store.read(id), first);
  const second = encodeSave("tally", id, { points: 2 });
  await store.write(id, second);
  assert.equal(await store.read(id), second);
  assert.deepEqual(saveFiles(path), [id + ".json"]);

  // A link cannot redirect a read to another file.
  const other = profileId(createProfileKey());
  symlinkSync(join(path, id + ".json"), join(path, other + ".json"));
  await assert.rejects(store.read(other));

  if (process.getuid?.() !== 0) {
    // A write that cannot complete leaves the previous save in place.
    chmodSync(path, 0o500);
    try {
      await assert.rejects(store.write(id, encodeSave("tally", id, { points: 9 })));
      assert.equal(await store.read(id), second);
    } finally {
      chmodSync(path, 0o700);
    }
  }
  assert.deepEqual(
    readdirSync(path).filter(name => name.endsWith(".tmp")),
    [`.${id}.interrupted.tmp`],
  );

  // A shared directory could expose saves to other users.
  const shared = directory(t);
  createLocalSaveStore(shared);
  await createLocalSaveStore(shared).read(id);
  chmodSync(shared, 0o755);
  if (process.getuid) await assert.rejects(createLocalSaveStore(shared).read(id), /private save directory/);
});

test("a player restores the same profile and progress in a new host process", bounded, async t => {
  const path = directory(t);
  async function start() {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./save-host.ts", import.meta.url)), path], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    t.after(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    });
    const lines = createInterface({ input: child.stdout });
    const saved: Points[] = [];
    const changes = new EventTarget();
    let port = 0;
    lines.on("line", line => {
      const message = JSON.parse(line);
      if (message.ready) port = message.port;
      if (message.saved) saved.push(message.saved);
      changes.dispatchEvent(new Event("change"));
    });
    const signal = AbortSignal.timeout(5000);
    while (!port) await once(changes, "change", { signal });
    return {
      child,
      url: `ws://127.0.0.1:${port}/play`,
      async saves(check: (saved: Points[]) => boolean) {
        const deadline = AbortSignal.timeout(4000);
        while (!check(saved)) await once(changes, "change", { signal: deadline });
      },
    };
  }
  async function stop(child: ChildProcess) {
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    const [code] = await exited;
    assert.equal(code, 0);
  }

  const first = await start();
  const { a, b } = await pair(first.url);
  const alice = a.seat.profile;
  const bob = b.seat.profile;
  assert(alice && bob && alice !== bob);
  assert.notEqual(alice, a.seat.token);
  await score(a, 2);
  await score(b, 1);
  await first.saves(saved => saved.some(s => s.points === 2) && saved.some(s => s.points === 1));
  await stop(first.child);

  const files = saveFiles(path);
  assert.deepEqual(files.sort(), [profileId(alice) + ".json", profileId(bob) + ".json"].sort());
  for (const file of files) {
    const text = readFileSync(join(path, file), "utf8");
    // A file holds neither the profile key nor a seat token.
    for (const secret of [alice, bob, a.seat.token, b.seat.token]) assert(!text.includes(secret));
  }

  const second = await start();
  // The same profiles restore their own progress, even in swapped seats.
  const restored = await pair(second.url, bob, alice);
  assert.equal(restored.a.seat.profile, undefined);
  assert.equal(restored.b.seat.profile, undefined);
  assert.deepEqual(restored.a.frame.state.points, [1, 2]);
  assert.deepEqual(restored.b.frame.state.points, [1, 2]);

  // A profile already in a seat cannot enter a second room on this host.
  assert.equal(await peer(second.url, { type: "create", profile: alice }).closed, 4009);

  // Other identities start fresh. A public profile ID is not a key.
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
  await stop(second.child);
  const third = await start();
  const again = await pair(third.url, alice, bob);
  assert.deepEqual(again.a.frame.state.points, [3, 1]);
  await stop(third.child);
});

test("rejected saves stay untouched and other profiles cannot load them", bounded, async t => {
  const path = directory(t);
  const local = createLocalSaveStore(path);
  const owner = createProfileKey();
  const thief = createProfileKey();
  const broken = createProfileKey();
  const future = createProfileKey();
  const ownerText = encodeSave("tally", profileId(owner), { points: 7 });
  await local.write(profileId(owner), ownerText);
  // Copy the owner's file under another profile ID. The recorded owner must match.
  copyFileSync(join(path, profileId(owner) + ".json"), join(path, profileId(thief) + ".json"));
  writeFileSync(join(path, profileId(broken) + ".json"), "{not json", { mode: 0o600 });
  const futureText = JSON.stringify({ ...JSON.parse(ownerText), version: 2, profile: profileId(future) });
  writeFileSync(join(path, profileId(future) + ".json"), futureText, { mode: 0o600 });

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
  assert.equal(readFileSync(join(path, profileId(thief) + ".json"), "utf8"), ownerText);
  assert.equal(readFileSync(join(path, profileId(broken) + ".json"), "utf8"), "{not json");
  assert.equal(readFileSync(join(path, profileId(future) + ".json"), "utf8"), futureText);
  assert(errors.length >= 4);
  for (const message of errors) {
    for (const secret of [owner, thief, broken, future, profileId(owner), profileId(thief)]) {
      assert(!message.includes(secret));
    }
  }
  // The real owner still restores the original progress.
  const restored = await pair(url, owner);
  assert.deepEqual(restored.a.frame.state.points, [7, 0]);
});

test(
  "a failed write keeps the last valid save and a later write stores the latest progress",
  bounded,
  async t => {
    const path = directory(t);
    const local = createLocalSaveStore(path);
    const disk = observed(local);
    const errors: string[] = [];
    t.mock.method(console, "error", (message: string) => errors.push(message));
    const host = createRoomHost(tally, {}, { saves: tallySaves(disk.store) });
    const url = await serve(t, host);
    const { a, b } = await pair(url);
    const key = a.seat.profile;
    assert(key);
    const id = profileId(key);
    await score(a, 1);
    await disk.until(writes => writes.some(w => w.points === 1));
    const valid = readFileSync(join(path, id + ".json"), "utf8");

    disk.fail(true);
    await score(a, 2);
    // Play continues while storage fails. The file keeps the last complete save.
    await score(b, 1);
    assert(errors.some(message => message.includes("previous save remains")));
    assert.equal(readFileSync(join(path, id + ".json"), "utf8"), valid);

    // A host stores the latest progress when the seat ends.
    disk.fail(false);
    a.socket.send(JSON.stringify({ type: "leave" }));
    await b.closed;
    await disk.until(writes => writes.some(w => w.points === 2));
    assert.deepEqual(JSON.parse(readFileSync(join(path, id + ".json"), "utf8")).progress, { points: 2 });

    // A storage outage refuses new admissions instead of starting a stale profile.
    t.mock.method(local, "read", async () => {
      throw new Error("Disk offline");
    });
    assert.equal(await peer(url, { type: "create", profile: key }).closed, 4010);
    assert(errors.some(message => message.includes("Could not read player saves")));
  },
);

test("games without a save adapter keep in-memory rooms and ignore profile keys", bounded, async t => {
  const host = createRoomHost(tally, {});
  const url = await serve(t, host);
  const key = createProfileKey();
  const { a, b } = await pair(url, key, createProfileKey());
  assert.equal(a.seat.profile, undefined);
  assert.equal(b.seat.profile, undefined);
  assert.deepEqual(Object.keys(a.seat).sort(), ["invite", "reconnectMs", "roomId", "slot", "token", "type"]);
  assert.deepEqual(a.frame.state.points, [0, 0]);
  await score(a, 1);
  // A second room with the same key is allowed. No profile exists without saves.
  const other = await pair(url, key);
  assert.deepEqual(other.a.frame.state.points, [0, 0]);
  for (const request of [
    { type: "create", profile: "short" },
    { type: "create", profile: null },
    { type: "join", invite: "AAAAAAAAAAAA", profile: key, extra: 1 },
    { type: "resume", token: a.seat.token, profile: key },
  ]) {
    assert.equal(await peer(url, request as Admission).closed, 4008);
  }
});

test("a restored state replays deterministically from its recorded trace", bounded, async t => {
  const path = directory(t);
  const local = createLocalSaveStore(path);
  const key = createProfileKey();
  await local.write(profileId(key), encodeSave("tally", profileId(key), { points: 5 }));
  const traces: Trace<Tally, number>[] = [];
  const disk = observed(local);
  const host = createRoomHost(
    tally,
    {},
    {
      saves: tallySaves(disk.store),
      capture(initial) {
        const recorder = createTraceRecorder<Tally, number>("tally", "1", initial);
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
  assert.deepEqual(trace.initialState, { points: [0, 5], steps: 0 });
  assert.deepEqual(trace.steps.at(-1)?.expectedState.points, final.points);

  const restored = tallySaves(local).restore(tally.initial(), 1, { points: 5 });
  const first = replayTrace(tally, trace, "1", restored);
  const twice = replayTrace(tally, structuredClone(trace), "1", restored);
  assert(first.ok && twice.ok);
  assert.equal(first.ticks, trace.steps.length);
  assert.deepEqual(first, twice);
  // The default initial state does not match a restored match.
  assert.equal(replayTrace(tally, trace, "1").ok, false);
});
