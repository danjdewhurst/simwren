import { createProfileKey, profileId, encodeSave } from "../src/server/saves.ts";
import { createSqliteSaveStore } from "../src/server/sqlite.ts";
import { createPersistentRoomHost, createRoomHost } from "../src/server/index.ts";
import { listenHost } from "../src/server/listen.ts";
import { game, recovery } from "./recovery-host.ts";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { reply } from "../src/server/pg-rooms.ts";
import { type Database, start } from "./persistent-child.ts";
import { closePeers, peer } from "./room-peer.ts";
import { connectionString } from "./postgres-url.ts";
import { bounded, directory, poll } from "./save-fixtures.ts";
import { type Points, type Tally, tally, tallySaves } from "./save-game.ts";
import { pair, score } from "./save-peers.ts";

function url(port: number) {
  return `ws://127.0.0.1:${port}/play`;
}

async function serve(
  t: TestContext,
  database: Database,
  options?: Parameters<typeof start>[1],
  restored?: () => void,
) {
  const host = await start(database, options, restored);
  let stop: Promise<void> | undefined;
  const close = () => (stop ??= host.close());
  t.after(() => Promise.all([close(), closePeers()]));
  return { rooms: host.rooms, url: url(host.port), close };
}

async function play(address: string) {
  const { a, b } = await pair(address);
  await score(a, 2);
  await score(b, 1);
  assert.deepEqual(b.frame.state.points, [2, 1]);
  return { a: a.seat, b: b.seat, steps: b.frame.state.steps };
}

async function recover(t: TestContext, database: Database, match: Awaited<ReturnType<typeof play>>) {
  const { a, b, steps } = match;
  assert(a.profile && b.profile);
  let restores = 0;
  const host = await serve(t, database, {}, () => restores++);
  assert.deepEqual(
    host.rooms.list().map(room => room.phase),
    ["paused"],
  );
  for (const profile of [a.profile, b.profile]) {
    assert.equal(await peer(host.url, { type: "create", profile }).closed, 4009);
  }
  const first = peer<Tally>(host.url, { type: "resume", token: a.token });
  const paused = await first.until(f => f.phase === "paused");
  assert.equal(paused.roomId, a.roomId);
  assert(paused.state.steps >= steps);
  assert.deepEqual(paused.state.points, [2, 1]);
  const second = peer<Tally>(host.url, { type: "resume", token: b.token });
  await second.until(f => f.phase === "playing");
  await score(second, 2);
  assert.deepEqual(second.frame.state.points, [2, 2]);
  await score(first, 3);
  assert.equal(restores, 0);
  first.socket.send(JSON.stringify({ type: "leave" }));
  assert.equal(await second.closed, 4004);
  await host.close();

  const next = await serve(t, database);
  assert.deepEqual(next.rooms.list(), []);
  const again = await pair(next.url, b.profile, a.profile);
  assert.deepEqual(again.a.frame.state.points, [2, 3]);
}

test("SQLite restores a killed match and releases both profiles on leave", bounded, async t => {
  const path = directory();
  const child = fork(new URL("./persistent-child.ts", import.meta.url), [path]);
  t.after(() => {
    child.kill("SIGKILL");
  });
  const [port] = await once(child, "message", { signal: t.signal });
  const match = await play(url(port));
  const exit = once(child, "exit", { signal: t.signal });
  child.kill("SIGKILL");
  await exit;
  await recover(t, { path }, match);
});

test("expiry releases the saved profiles and verification leaves them untouched", bounded, async t => {
  const database = { path: directory() };
  const host = await serve(t, database);
  const { a, b } = await play(host.url);
  assert(a.profile && b.profile);
  await host.close();
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 61000);
  const next = await serve(t, database);
  clock.mock.restore();
  assert.deepEqual(next.rooms.list(), []);
  assert.equal(await peer(next.url, { type: "resume", token: a.token }).closed, 4003);
  const check = next.rooms.verify();
  assert(check.ok);
  const users = [a.profile, b.profile].map(profile =>
    peer<Tally>(next.url, { type: "join", invite: check.invite, profile }),
  );
  await Promise.all(users.map(user => user.until(frame => frame.phase === "playing")));
  const first = users[0];
  assert(first);
  assert.equal(first.seat.profile, undefined);
  assert.deepEqual(first.frame.state.points, [0, 0]);
  await score(first, 3);
  await next.close();
  const reopened = await serve(t, database);
  assert.deepEqual(reopened.rooms.list(), []);
  const again = await pair(reopened.url, a.profile, b.profile);
  assert.deepEqual(again.a.frame.state.points, [2, 1]);
});

test("a lost first commit reply keeps the tokens of both seats retryable", bounded, async t => {
  t.mock.method(console, "error", () => {});
  const host = await serve(t, {
    client: {
      async query(sql) {
        if (sql === "COMMIT") throw new Error("reply lost");
        if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    },
  });
  const a = peer(host.url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  assert(a.seat.invite);
  const b = peer(host.url, { type: "join", invite: a.seat.invite });
  assert.equal(await b.closed, 1012);
  for (const user of [a, b])
    assert.equal(await peer(host.url, { type: "resume", token: user.seat.token }).closed, 1012);
});

test("a silent PostgreSQL connection closes every match and lets the host stop", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (text: string) => errors.push(text));
  let silent = false;
  let release = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const host = await start({
    client: {
      async query(sql) {
        if (silent) await gate;
        if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    },
  });
  // Without a limit this test fails, and its host must still stop.
  t.after(() => {
    release();
    return Promise.allSettled([host.rooms.draining || host.close(), closePeers()]);
  });
  const address = url(host.port);
  const users = [await pair(address), await pair(address)].flatMap(({ a, b }) => [a, b]);
  t.mock.property(reply, "ms", 50);
  silent = true;
  assert.deepEqual(await Promise.all(users.map(user => user.closed)), [1012, 1012, 1012, 1012]);
  assert(host.rooms.draining);
  assert.deepEqual(host.rooms.list(), []);
  assert.match(errors[0] ?? "", /^PostgreSQL did not answer/);
  // Either result of the last commit can be durable, so only a restart decides.
  for (const { seat } of users) {
    assert.equal(await peer(address, { type: "resume", token: seat.token }).closed, 1012);
    assert.equal(await peer(address, { type: "create", profile: seat.profile }).closed, 4011);
  }
  await assert.rejects(host.close(), /did not answer/);
});

test("PostgreSQL restores a paused match and releases both profiles on leave", {
  ...bounded,
  skip: !connectionString,
}, async t => {
  const { Client } = createRequire(import.meta.url)("pg");
  const client = new Client({ connectionString });
  const schema = `simwren_persistent_${process.pid}`;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA ${schema}`);
    try {
      await client.query(`SET search_path TO ${schema}`);
      await t.test("an uncertain first commit keeps seat tokens retryable until restart", async context => {
        context.mock.method(console, "error", () => {});
        const lost = await serve(context, {
          client: {
            async query(sql: string, values?: string[]) {
              const response = await client.query(sql, values);
              if (sql === "COMMIT") throw new Error("reply lost");
              return response;
            },
          },
        });
        const a = peer(lost.url, { type: "create" });
        await a.until(f => f.phase === "waiting");
        assert(a.seat.invite);
        const b = peer(lost.url, { type: "join", invite: a.seat.invite });
        assert.equal(await b.closed, 1012);
        for (const user of [a, b])
          assert.equal(await peer(lost.url, { type: "resume", token: user.seat.token }).closed, 1012);
        await lost.close();
        const next = await serve(context, { client });
        const users = [a, b].map(user => peer(next.url, { type: "resume", token: user.seat.token }));
        await Promise.all(users.map(user => user.until(frame => frame.phase === "playing")));
        assert(next.rooms.close(a.frame.roomId));
        await next.close();
      });
      await t.test("restart on a dedicated client", async context => {
        const host = await serve(context, { client });
        const match = await play(host.url);
        await host.close();
        await recover(context, { client }, match);
      });
    } finally {
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  } finally {
    await client.end();
  }
});

test(
  "a failed save publishes no new tick and retains both profiles for simultaneous resume",
  bounded,
  async t => {
    const database = { path: directory() };
    const first = await serve(t, database);
    const match = await play(first.url);
    await first.close();
    const db = new DatabaseSync(database.path);
    db.exec(`CREATE TRIGGER block BEFORE INSERT ON simwren_saves
    WHEN json_extract(CAST(NEW.data AS TEXT),'$.progress.points') = 3
    BEGIN SELECT RAISE(IGNORE); END`);
    db.close();
    const second = await serve(t, database);
    const resume = async (address: string, tokens: string[]) => {
      const users = tokens.map(token => peer<Tally>(address, { type: "resume", token }));
      await Promise.all(users.map(user => user.until(f => f.phase === "playing")));
      return users;
    };
    const users = await resume(second.url, [match.a.token, match.b.token]);
    const a = users[0];
    assert(a);
    t.mock.method(console, "error", () => {});
    a.send(1);
    assert.equal(await a.closed, 1012);
    assert.equal(a.frame.state.points[0], 2);
    assert(second.rooms.draining);
    await second.close();
    const third = await serve(t, database);
    const back = await resume(
      third.url,
      users.map(user => user.seat.token),
    );
    for (const user of back) assert.deepEqual(user.frame.state.points, [2, 1]);
  },
);

test("startup rejects a mismatched profile and releases the database lock", bounded, async t => {
  const database = { path: directory() };
  const host = await serve(t, database);
  await play(host.url);
  await host.close();
  const db = new DatabaseSync(database.path);
  db.exec("DELETE FROM simwren_saves");
  db.close();
  await assert.rejects(start(database), /ownership or progress/);
  await assert.rejects(start(database), /ownership or progress/);
});

test("an expired match from a host without combined saves does not block startup", bounded, async t => {
  const path = directory();
  const acceptsState = (value: unknown): value is Tally => !!value && typeof value === "object";
  const host = createRoomHost(tally, {}, { recovery: { path, gameId: "tally", acceptsState } });
  const listener = await listenHost(host, 0, "127.0.0.1");
  t.after(() => Promise.all([listener.close(), closePeers()]));
  await pair(url(listener.port));
  await listener.close();
  await assert.rejects(
    start({ path }),
    /host without combined player saves\. .* delete row [a-f0-9-]{36} from simwren_rooms/,
  );
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 61000);
  const next = await serve(t, { path });
  clock.mock.restore();
  assert.deepEqual(next.rooms.list(), []);
  await next.close();
  const db = new DatabaseSync(path);
  assert.deepEqual(db.prepare("SELECT id FROM simwren_rooms").all(), []);
  db.close();
});

for (const mode of [
  "shutdown",
  "leave",
  "expiry",
  "backlog",
  "batch",
  "split",
  "split-last",
  "resume",
  "large",
])
  test("slow commit during " + mode, bounded, async t => {
    let now = 0;
    const split = mode.startsWith("split");
    if (mode === "backlog" || split) t.mock.method(performance, "now", () => now);
    let unblock = () => {};
    const gate = new Promise<void>(resolve => {
      unblock = resolve;
    });
    let notify = () => {};
    const blocked = new Promise<void>(resolve => {
      notify = resolve;
    });
    let commits = 0;
    let unlocked = false;
    const host = await serve(
      t,
      {
        client: {
          async query(sql: string) {
            if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
            if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
            if (sql === "COMMIT" && ++commits === 2) {
              notify();
              await gate;
            }
            if (sql.includes("pg_advisory_unlock")) unlocked = true;
            return { rows: [{ ok: true }], rowCount: 1 };
          },
        },
      },
      {
        partial: mode === "resume",
        reconnectMs: mode === "expiry" ? 20 : 60000,
        ...(mode === "backlog" ? { cadence: { every: 1, maxCatchUp: 18 } } : {}),
        ...(mode === "split-last" ? { cadence: { every: 1 } } : {}),
        ...(mode === "split"
          ? { cadence: { every: 1 }, batch: { limit: 1, select: (xs: readonly number[]) => xs[0] ?? null } }
          : {}),
        ...(mode === "batch"
          ? { batch: { limit: 64, select: (xs: readonly number[]) => xs[0] ?? null } }
          : {}),
      },
    );
    try {
      const { a, b } = await pair(host.url);
      now = split ? 20 : 360;
      await blocked;
      assert.equal(a.frame.tick, 0);
      assert.equal(host.rooms.list()[0]?.tick, 0);
      if (mode === "backlog") {
        a.send(1);
        a.socket.send(JSON.stringify({ type: "ping" }));
        await once(a.socket, "message");
        unblock();
        const caughtUp = await a.until(f => f.tick === 18);
        assert.equal(caughtUp.ack, 0);
        now = 380;
        assert.equal((await a.until(f => f.ack === 1)).state.points[0], 1);
        return;
      }
      if (split) {
        const epoch = a.frame.epoch;
        const send = async () => {
          a.send(1, epoch);
          a.socket.send(JSON.stringify({ type: "ping" }));
          await once(a.socket, "message");
        };
        await send();
        now = 40;
        // Allow the already scheduled 20 ms timeout to enqueue tick two.
        await new Promise(resolve => setTimeout(resolve, 50));
        await send();
        unblock();
        const second = await a.until(f => f.tick === 2);
        assert.equal(second.ack, 1);
        assert.equal(second.state.points[0], 1);
        now = 60;
        const third = await a.until(f => f.tick === 3);
        assert.equal(third.ack, 2);
        assert.equal(third.state.points[0], 2);
        return;
      }
      if (mode === "large") {
        // The envelope has space for this command of 2050 bytes, but the limit is 2048.
        a.send("é".repeat(1024));
        assert.equal(await a.closed, 1009);
        unblock();
        await b.until(f => f.phase === "paused");
        return;
      }
      if (mode === "batch") {
        for (let i = 0; i < 100; i++) a.send(1);
        b.send(1);
        await Promise.all(
          [a, b].map(async p => {
            p.socket.send(JSON.stringify({ type: "ping" }));
            await once(p.socket, "message");
          }),
        );
        unblock();
        const frame = await a.until(f => f.ack === 100 && f.tick >= 2);
        assert.deepEqual(frame.state.points, [1, 1]);
        assert.equal((await b.until(f => f.tick >= 2)).ack, 1);
        return;
      }
      if (mode !== "shutdown") {
        if (mode === "leave") a.socket.send(JSON.stringify({ type: "leave" }));
        a.socket.close();
        await a.closed;
        if (mode === "expiry") await new Promise(resolve => setTimeout(resolve, 60));
        unblock();
        if (mode === "resume") {
          const paused = await b.until(f => f.phase === "paused");
          const resumed = peer(host.url, { type: "resume", token: a.seat.token });
          const playing = await resumed.until(f => f.phase === "playing");
          for (const frame of [paused, playing]) {
            assert("retained" in frame);
            assert.deepEqual(frame.retained, [{ tick: 1, events: [frame.slot, 1] }]);
          }
          return;
        }
        assert.equal(await b.closed, mode === "leave" ? 4004 : 4003);
        // Two checkpoints and the room removal.
        assert.equal(commits, 3);
        return;
      }
      const stopped = host.rooms.stop();
      await new Promise(resolve => setImmediate(resolve));
      assert(!unlocked);
      unblock();
      await stopped;
      assert(unlocked);
      assert.equal(commits, 3);
    } finally {
      unblock();
    }
  });

for (const inputPolicy of ["first", "last"] as const)
  test(
    `a slow commit keeps every player connected and holds the ${inputPolicy} legal input`,
    bounded,
    async t => {
      let unblock = () => {};
      const gate = new Promise<void>(resolve => {
        unblock = resolve;
      });
      let notify = () => {};
      const blocked = new Promise<void>(resolve => {
        notify = resolve;
      });
      let commits = 0;
      const checked = [0, 0];
      const host = await serve(
        t,
        {
          client: {
            async query(sql) {
              if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
              if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
              if (sql === "COMMIT" && ++commits === 2) {
                notify();
                await gate;
              }
              return { rows: [{ ok: true }], rowCount: 1 };
            },
          },
        },
        {
          rules: {
            inputPolicy,
            accepts: (value): value is number => Number.isSafeInteger(value),
            legal(_, slot, input) {
              checked[slot] = (checked[slot] ?? 0) + 1;
              return input > 0;
            },
            step: (state, frame) => ({
              points: state.points.map((points, slot) => frame[slot] ?? points),
              steps: state.steps + 1,
            }),
          },
        },
      );
      try {
        const { a, b } = await pair(host.url);
        await blocked;
        // Malformed and illegal inputs never replace a legal one, however many arrive.
        for (let i = 0; i < 100; i++) a.send("malformed");
        a.send(-1);
        for (let i = 1; i <= 200; i++) a.send(i);
        a.send(-1);
        for (let i = 0; i < 100; i++) a.send(null);
        const pong = async (player: typeof a) => {
          player.socket.send(JSON.stringify({ type: "ping" }));
          await Promise.race([once(player.socket, "message"), player.closed]);
        };
        await pong(a);
        b.send(7);
        await pong(b);
        unblock();
        const frame = await a.until(f => f.ack === 402);
        assert.deepEqual(frame.state.points, [inputPolicy === "first" ? 1 : 200, 7]);
        assert.equal((await b.until(f => f.tick >= 3)).ack, 1);
        assert.equal(host.rooms.list()[0]?.phase, "playing");
        // One seat holds a bounded number of inputs.
        assert((checked[0] ?? 0) <= 64);
      } finally {
        unblock();
      }
    },
  );

test("a capture factory can end the room before its first step", bounded, async t => {
  const database = { path: directory() };
  let finishes = 0;
  let steps = 0;
  const host = await serve(t, database, {
    rules: {
      step(state, inputs) {
        steps++;
        return tally.step(state, inputs);
      },
    },
    capture: (_, id) => {
      host.rooms.close(id);
      return { record() {}, finish: () => finishes++ };
    },
  });
  const { a } = await pair(host.url);
  assert.equal(await a.closed, 4004);
  assert.deepEqual([finishes, steps], [1, 0]);
  await host.close();
  const next = await serve(t, database);
  assert.deepEqual(next.rooms.list(), []);
});

test("a match is stored only after both players were connected together", bounded, async t => {
  const database = { path: directory() };
  const rows = () => {
    const db = new DatabaseSync(database.path);
    try {
      return ["simwren_rooms", "simwren_saves"].map(
        table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n,
      );
    } finally {
      db.close();
    }
  };
  for (const complete of [false, true]) {
    const host = await serve(t, database);
    const a = peer<Tally>(host.url, { type: "create" });
    await a.until(f => f.phase === "waiting");
    assert(a.seat.invite);
    a.socket.terminate();
    await poll(() => host.rooms.list()[0]?.connected[0] === false);
    const b = peer<Tally>(host.url, { type: "join", invite: a.seat.invite });
    const waiting = await b.until(f => f.phase === "waiting");
    // The creator still has the rest of the invite time.
    assert(waiting.expiresInMs && waiting.expiresInMs > 60_000);
    if (complete) {
      peer<Tally>(host.url, { type: "resume", token: a.seat.token });
      await b.until(f => f.phase === "playing");
    }
    await host.close();
    assert.deepEqual(rows(), complete ? [1, 2] : [0, 0]);
  }
});

test("a half-closed player cannot hold back the frames of the others", bounded, async t => {
  const host = await serve(t, { path: directory() }, { reconnectMs: 5000 });
  const connected = () => host.rooms.list()[0]?.connected;
  // The peer sends its close frame but never ends the connection. No heartbeat comes in this test.
  async function halfClose(player: ReturnType<typeof peer<Tally>>, slot: number) {
    player.socket.pause();
    player.socket.close();
    await poll(() => connected()?.[slot] === false);
  }
  const a = peer<Tally>(host.url, { type: "create" });
  await a.until(f => f.phase === "waiting");
  assert(a.seat.invite);
  await halfClose(a, 0);
  const b = peer<Tally>(host.url, { type: "join", invite: a.seat.invite });
  assert.deepEqual((await b.until(f => f.phase === "waiting")).connected, [false, true]);

  const back = peer<Tally>(host.url, { type: "resume", token: a.seat.token });
  await b.until(f => f.phase === "playing");
  back.socket.terminate();
  await b.until(f => f.phase === "paused");
  await halfClose(b, 1);
  const again = peer<Tally>(host.url, { type: "resume", token: back.seat.token });
  const paused = await again.until(f => f.phase === "paused" && f.expiresInMs !== undefined);
  assert.deepEqual(paused.connected, [true, false]);
  for (const player of [a, b]) player.socket.terminate();
});

test("a storage failure names the room, the tick and the database cause", bounded, async t => {
  let refuse = false;
  const host = await serve(t, {
    client: {
      async query(sql) {
        if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
        if (refuse && sql.startsWith("INSERT INTO simwren_saves"))
          throw Object.assign(new Error("permission denied for table simwren_saves"), { code: "42501" });
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    },
  });
  const errors = t.mock.method(console, "error", () => {});
  const { a } = await pair(host.url);
  refuse = true;
  // The host writes a save only after its progress changed.
  a.send(1);
  assert.equal(await a.closed, 1012);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(
    String(errors.mock.calls[0]?.arguments[0]),
    new RegExp(
      `write tick \\d+ of room ${a.frame.roomId}: .*: permission denied for table simwren_saves \\(42501\\)\\. `,
    ),
  );
});

test("a game failure removes the match and keeps the player saves", bounded, async t => {
  const database = { path: directory() };
  const host = await serve(t, database, {
    rules: {
      step(state, inputs) {
        if (inputs[1]) throw new Error("rule bug");
        return tally.step(state, inputs);
      },
    },
  });
  const { a, b } = await pair(host.url);
  await score(a, 2);
  b.send(1);
  assert.equal(await b.closed, 1011);
  await host.close();
  const next = await serve(t, database);
  assert.deepEqual(next.rooms.list(), []);
  const again = await pair(next.url, a.seat.profile, b.seat.profile);
  assert.deepEqual(again.a.frame.state.points, [2, 0]);
});

test("mixed save versions survive full checkpoints and seat recovery", bounded, async t => {
  const database = { path: directory() };
  const key = createProfileKey();
  const id = profileId(key);
  const db = createSqliteSaveStore(database.path);
  await db.write("tally", id, encodeSave("tally", id, { points: 1 }, 2));
  await db.close();
  const host = await serve(t, database);
  const { a, b } = await pair(host.url, key);
  assert(b.seat.profile);
  const other = profileId(b.seat.profile);
  await host.close();
  const next = await serve(t, database);
  const users = [a, b].map(user => peer<Tally>(next.url, { type: "resume", token: user.seat.token }));
  await Promise.all(users.map(user => user.until(frame => frame.phase === "playing")));
  await next.close();
  const store = createSqliteSaveStore(database.path);
  try {
    for (const [profile, version] of [
      [id, 2],
      [other, 1],
    ] as const) {
      const text = await store.read("tally", profile);
      assert(text);
      assert.equal(JSON.parse(text).version, version);
    }
  } finally {
    await store.close();
  }
});

test("a persistent room writes only the player saves that changed", bounded, async t => {
  let ticks = 0;
  const written: number[] = [];
  let removed = false;
  const host = await serve(t, {
    client: {
      async query(sql, values) {
        if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
        if (sql.startsWith("INSERT INTO simwren_rooms")) ticks++;
        if (sql.startsWith("INSERT INTO simwren_saves"))
          written.push(JSON.parse(values?.[2] ?? "").progress.points);
        if (sql.startsWith("DELETE")) removed = true;
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    },
  });
  const { a, b } = await pair(host.url);
  await a.until(frame => frame.tick >= 5);
  assert(ticks >= 5);
  assert.deepEqual(written, [0, 0]);
  await score(b, 1);
  await b.until(frame => frame.tick >= 10);
  assert.deepEqual(written, [0, 0, 1]);
  // The next match cannot rely on what an earlier match wrote.
  a.socket.send(JSON.stringify({ type: "leave" }));
  await b.closed;
  assert(removed);
  const next = await pair(host.url);
  await next.a.until(frame => frame.tick >= 2);
  assert.deepEqual(written, [0, 0, 1, 0, 0]);
});

test("a save that a persistent host cannot use refuses the player or ends the match", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const database = { path: directory() };
  const key = createProfileKey();
  const id = profileId(key);
  const store = createSqliteSaveStore(database.path);
  await store.write("tally", id, encodeSave("tally", id, { points: -1 }));
  await store.close();
  const host = await serve(t, database);
  assert.equal(await peer(host.url, { type: "create", profile: key }).closed, 4013);
  const waiting = peer<Tally>(host.url, { type: "create" });
  await waiting.until(frame => frame.phase === "waiting");
  const { invite } = waiting.seat;
  assert(invite);
  assert.equal(await peer(host.url, { type: "join", invite, profile: key }).closed, 4013);
  assert.equal(waiting.frame.phase, "waiting");
  await host.close();

  const db = new DatabaseSync(database.path);
  db.prepare("UPDATE simwren_saves SET data = ?").run(Buffer.from(encodeSave("tally", id, { points: 1 })));
  db.close();
  errors.length = 0;
  const failing = await serve(t, database, {}, () => {
    throw new Error("Restore failed");
  });
  const a = peer<Tally>(failing.url, { type: "create" });
  await a.until(frame => frame.phase === "waiting");
  assert(a.seat.invite);
  const b = peer<Tally>(failing.url, { type: "join", invite: a.seat.invite, profile: key });
  assert.deepEqual(await Promise.all([a.closed, b.closed]), [4013, 4013]);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /Restore failed.*did not use the saved progress/);
  await failing.close();

  // Slot 1 breaks the save rules during play.
  const broken = await serve(t, database, {
    rules: {
      step: (state, frame) => ({ ...tally.step(state, frame), points: frame[0] ? [-1, 0] : [0, 0] }),
    },
  });
  const match = await pair(broken.url);
  match.a.send(1);
  assert.equal(await match.b.closed, 1012);
  assert(broken.rooms.draining);
});

test("a commit fails if accepts refuses the value that a load would read", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const path = directory();
  const { store: _, ...saves } = tallySaves({ read: async () => undefined, write: async () => {} });
  const host = await listenHost(
    await createPersistentRoomHost(
      tally,
      {},
      {
        database: { path },
        recovery: { gameId: "tally", acceptsState: (value): value is Tally => !!value },
        saves: {
          ...saves,
          // JSON does not keep the missing prototype.
          progress: (state, slot) => Object.assign(Object.create(null), saves.progress(state, slot)),
          accepts: (value): value is Points =>
            saves.accepts(value) && (value.points <= 1 || Object.getPrototypeOf(value) === null),
        },
      },
    ),
    0,
    "127.0.0.1",
  );
  t.after(() => Promise.allSettled([host.close(), closePeers()]));
  const { a } = await pair(url(host.port));
  await score(a, 1);
  a.send(1);
  assert.equal(await a.closed, 1012);
  assert(errors.some(message => message.includes("Game rejected player progress.")));
});

test("a player returns to a save that a class instance checked", bounded, async t => {
  const saves = tallySaves({ read: async () => undefined, write: async () => {} });
  class Saves {
    gameId = "tally";
    progress(state: Tally, slot: number) {
      return saves.progress(state, slot);
    }
    accepts(value: unknown): value is Points {
      return this.gameId === "tally" && saves.accepts(value);
    }
    restore(state: Tally, slot: number, saved: Points) {
      return this.accepts(saved) ? saves.restore(state, slot, saved) : state;
    }
  }
  const host = await listenHost(
    await createPersistentRoomHost(
      tally,
      {},
      {
        database: { path: directory() },
        recovery: { gameId: "tally", acceptsState: (value): value is Tally => !!value },
        saves: new Saves(),
      },
    ),
    0,
    "127.0.0.1",
  );
  t.after(() => Promise.allSettled([host.close(), closePeers()]));
  const { a } = await pair(url(host.port));
  const { profile } = a.seat;
  assert(profile);
  await score(a, 2);
  a.socket.send(JSON.stringify({ type: "leave" }));
  await a.closed;
  const again = peer<Tally>(url(host.port), { type: "create", profile });
  await again.until(frame => frame.phase === "waiting");
  assert.deepEqual(again.frame.state.points, [2, 0]);
});

test("automatic shutdown handles a failed unlock and explicit stop still rejects", bounded, async t => {
  const errors: string[] = [];
  t.mock.method(console, "error", (text: string) => errors.push(text));
  const host = await createPersistentRoomHost(
    game,
    {},
    {
      database: {
        client: {
          async query(sql) {
            if (sql.includes("pg_advisory_unlock")) throw new Error("lost connection");
            return { rows: sql.startsWith("SELECT CASE WHEN") ? [] : [{ ok: true }], rowCount: 1 };
          },
        },
      },
      recovery: recovery("unused"),
      saves: {
        gameId: "counter",
        progress: state => state,
        accepts: (x): x is number => typeof x === "number",
        restore: (_, __, value) => value,
      },
    },
  );
  const closed = once(host.sockets, "close");
  host.sockets.close();
  await closed;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(errors.length, 1);
  await assert.rejects(host.rooms.stop(), /lost connection/);
  host.server.close();
});

test("a pending or failed deletion keeps a disconnected player's token retryable", bounded, async t => {
  let finish = () => {};
  const gate = new Promise<void>(resolve => {
    finish = resolve;
  });
  let notify = () => {};
  const blocked = new Promise<void>(resolve => {
    notify = resolve;
  });
  const host = await serve(t, {
    client: {
      async query(sql) {
        if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
        if (sql.startsWith("DELETE")) {
          notify();
          await gate;
          throw new Error("lost database");
        }
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    },
  });
  t.mock.method(console, "error", () => {});
  try {
    const { a, b } = await pair(host.url);
    a.socket.terminate();
    await b.until(frame => frame.phase === "paused");
    b.socket.send(JSON.stringify({ type: "leave" }));
    await blocked;
    const resume = () => peer(host.url, { type: "resume", token: a.seat.token }).closed;
    assert.equal(await resume(), 4010);
    finish();
    assert.equal(await b.closed, 1012);
    assert.equal(await resume(), 1012);
  } finally {
    finish();
  }
});

test("a pending commit holds a bounded number of returning connections", bounded, async t => {
  let finish = () => {};
  const gate = new Promise<void>(resolve => {
    finish = resolve;
  });
  let armed = false;
  let notify = () => {};
  const blocked = new Promise<void>(resolve => {
    notify = resolve;
  });
  const host = await serve(t, {
    client: {
      async query(sql) {
        if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
        if (sql === "COMMIT" && armed) {
          notify();
          await gate;
        }
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    },
  });
  try {
    const { a, b } = await pair(host.url);
    a.socket.terminate();
    await b.until(f => f.phase === "paused");
    b.socket.terminate();
    await poll(() => host.rooms.list().every(room => !room.connected.includes(true)));
    // The offer to the first player waits for this commit, and the second player returns meanwhile.
    armed = true;
    const first = peer<Tally>(host.url, { type: "resume", token: a.seat.token });
    await blocked;
    const resume = async () => {
      const player = peer<Tally>(host.url, { type: "resume", token: b.seat.token });
      await once(player.socket, "open");
      // The host answers a ping only after the request, and never on a connection that it closes.
      const code = await Promise.race([player.closed, player.flush()]);
      return { player, code };
    };
    const held = [];
    for (let i = 0; i < 6; i++) held.push(await resume());
    assert.deepEqual(
      held.map(({ code }) => code),
      Array(6).fill(undefined),
    );
    assert.equal((await resume()).code, 4010);
    armed = false;
    finish();
    // The first connection in the queue gets the seat.
    await Promise.all([first, held[0]?.player].map(player => player?.until(f => f.phase === "playing")));
    for (const { player } of held.slice(1)) assert.equal(await player.closed, 4009);
  } finally {
    finish();
  }
});

test("a silent connection loses its seat only after the pending commit", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish = () => {};
  const gate = new Promise<void>(resolve => {
    finish = resolve;
  });
  let armed = false;
  let notify = () => {};
  const blocked = new Promise<void>(resolve => {
    notify = resolve;
  });
  const host = await serve(t, {
    client: {
      async query(sql) {
        if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
        if (sql === "COMMIT" && armed) {
          notify();
          await gate;
        }
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    },
  });
  try {
    const a = peer<Tally>(host.url, { type: "create" });
    await a.until(f => f.phase === "waiting");
    assert(a.seat.invite);
    const silent = peer<Tally>(host.url, { type: "join", invite: a.seat.invite }, { autoPong: false });
    await silent.until(f => f.phase === "playing");
    const resume = () => peer<Tally>(host.url, { type: "resume", token: silent.seat.token });
    armed = true;
    await blocked;
    assert.equal(await resume().closed, 4009);
    t.mock.timers.tick(2000);
    assert.equal(await silent.closed, 1006);
    // The commit still owns the roster, so the seat stays closed to every attempt.
    assert.equal(await resume().closed, 4009);
    armed = false;
    finish();
    await a.until(f => f.phase === "paused");
    const back = resume();
    await back.until(f => f.phase === "playing");
    assert.equal(back.frame.slot, 1);
    await score(back, 1);
  } finally {
    finish();
  }
});

test("a profile key cannot take a silent seat from a pending commit", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish = () => {};
  const gate = new Promise<void>(resolve => {
    finish = resolve;
  });
  let armed = false;
  let notify = () => {};
  const blocked = new Promise<void>(resolve => {
    notify = resolve;
  });
  const host = await serve(t, {
    client: {
      async query(sql) {
        if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
        if (sql === "COMMIT" && armed) {
          notify();
          await gate;
        }
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    },
  });
  try {
    const a = peer<Tally>(host.url, { type: "create" });
    await a.until(f => f.phase === "waiting");
    assert(a.seat.invite);
    const silent = peer<Tally>(host.url, { type: "join", invite: a.seat.invite }, { autoPong: false });
    await silent.until(f => f.phase === "playing");
    const { profile, token } = silent.seat;
    assert(profile);
    const create = () => peer(host.url, { type: "create", profile }).closed;
    armed = true;
    await blocked;
    assert.deepEqual(await Promise.all([create(), create()]), [4009, 4009]);
    t.mock.timers.tick(2000);
    assert.equal(await silent.closed, 1006);
    assert.equal(await create(), 4009);
    armed = false;
    finish();
    await a.until(f => f.phase === "paused");
    // The stored match keeps the profile. Only the seat token returns to it.
    assert.equal(await create(), 4009);
    assert.equal(host.rooms.list().length, 1);
    const back = peer<Tally>(host.url, { type: "resume", token });
    await back.until(f => f.phase === "playing");
    assert.equal(back.frame.slot, 1);
    await score(back, 1);
    assert.equal(await create(), 4009);
    assert.equal(host.rooms.list().length, 1);
  } finally {
    finish();
  }
});

test("a profile key drops a silent connection in a restored match", bounded, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const database = { path: directory() };
  const first = await serve(t, database);
  const { a, b } = await play(first.url);
  await first.close();
  const host = await serve(t, database);
  const live = peer<Tally>(host.url, { type: "resume", token: a.token });
  await live.until(f => f.phase === "paused");
  const silent = peer<Tally>(host.url, { type: "resume", token: b.token }, { autoPong: false });
  await live.until(f => f.phase === "playing");
  const create = () => peer(host.url, { type: "create", profile: b.profile }).closed;
  assert.equal(await create(), 4009);
  t.mock.timers.tick(2000);
  assert.equal(await silent.closed, 1006);
  await live.until(f => f.phase === "paused");
  assert.equal(await create(), 4009);
  assert.equal(host.rooms.list().length, 1);
});

for (const failure of ["timeout", "no row"])
  test(`a failed room removal (${failure}) leaves other PostgreSQL matches running`, bounded, async t => {
    let removals = 0;
    const host = await serve(t, {
      client: {
        async query(sql) {
          if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
          if (sql.startsWith("SELECT nextval")) return { rows: [{ revision: "1" }], rowCount: 1 };
          if (sql.startsWith("DELETE") && ++removals === 1) {
            if (failure === "no row") return { rows: [], rowCount: 0 };
            throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
          }
          return { rows: [{ ok: true }], rowCount: 1 };
        },
      },
    });
    const errors = t.mock.method(console, "error", () => {});
    const first = await pair(host.url);
    const second = await pair(host.url);
    first.a.socket.send(JSON.stringify({ type: "leave" }));
    assert.equal(await first.b.closed, 1012);
    assert(host.rooms.draining);
    assert.match(
      String(errors.mock.calls[0]?.arguments[0]),
      failure === "timeout"
        ? /remove the record of room \S+: canceling statement due to statement timeout \(57014\)\. /
        : /remove the record of room \S+: Room checkpoint was not removed\. /,
    );
    await score(second.a, 3);
    assert.deepEqual(
      host.rooms.list().map(room => room.phase),
      ["playing"],
    );
    second.a.socket.send(JSON.stringify({ type: "leave" }));
    assert.equal(await second.b.closed, 4004);
  });

test("listener observes unlock rejection while player sockets close", bounded, async () => {
  const host = await start({
    client: {
      async query(sql) {
        if (sql.startsWith("SELECT CASE WHEN")) return { rows: [], rowCount: 0 };
        if (sql.includes("pg_advisory_unlock")) throw new Error("unlock failed");
        return { rows: [{ ok: true }], rowCount: 1 };
      },
    },
  });
  const a = peer(url(host.port), { type: "create" });
  await a.until(frame => frame.phase === "waiting");
  await assert.rejects(host.close(), /unlock failed/);
  await a.closed;
});

test("persistent rooms commit each catch-up step before the next snapshot", bounded, async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const host = await serve(t, { path: directory() }, { cadence: { every: 3, maxCatchUp: 3 } });
  const { a } = await pair(host.url);
  now = 200;
  const frame = await a.until(f => f.tick > 0);
  assert.equal(frame.tick, 3);
  assert.equal(frame.state.steps, 3);
});
