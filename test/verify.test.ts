import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { control, startControl, type VerifyAction } from "../deploy/control.ts";
import { health } from "../deploy/runtime.ts";
import { verificationOrigin, verifyPlayers } from "../deploy/verify.ts";
import { createTideCallRooms } from "../examples/tide-call/serve.ts";
import type { View } from "../examples/tide-call/game.ts";
import { createSeedDashRooms } from "../examples/seed-dash/serve.ts";
import { game, type Field } from "../examples/seed-dash/game.ts";
import type { PrivateGame } from "../src/game.ts";
import { createRoomHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";
import { invokeHere, parseResult } from "./cli-process.ts";
import { peer } from "./room-peer.ts";
import { poll } from "./save-fixtures.ts";

const bounded = { timeout: 10000 };
async function serve(t: TestContext, host = createSeedDashRooms({}, health)) {
  const { port, close } = await listenHost(host, 0, "127.0.0.1");
  t.after(close);
  return { port, url: "ws://127.0.0.1:" + port + "/play", rooms: host.rooms, host };
}

test(
  "only two-player hosts with a score predicate can start a check within admission limits",
  bounded,
  async t => {
    for (const host of [
      createRoomHost(game, {}),
      createRoomHost({ ...game, slots: 1 }, {}, { verifyScore: () => true }),
    ]) {
      const { rooms } = await serve(t, host);
      assert.deepEqual(rooms.verify(), { ok: false, code: "unsupported" });
      assert.deepEqual(rooms.list(), []);
    }
    const { rooms, url } = await serve(t, createSeedDashRooms({ maxRooms: 1 }));
    rooms.setDraining(true);
    assert.deepEqual(rooms.verify(), { ok: false, code: "draining" });
    rooms.setDraining(false);
    const run = rooms.verify();
    assert(run.ok);
    assert.deepEqual(rooms.verify(), { ok: false, code: "full" });
    assert.equal(await peer(url, { type: "create" }).closed, 4010);
    run.close();
    assert.deepEqual(rooms.list(), []);
  },
);

test(
  "the host isolates verification evidence and ignores invalid moves and early reconnects",
  bounded,
  async t => {
    const events = new EventTarget();
    const { rooms, url } = await serve(
      t,
      createSeedDashRooms({
        onEvent(event) {
          if (event.type === "disconnected") events.dispatchEvent(new Event("disconnect"));
        },
      }),
    );
    const regular = peer(url, { type: "create" });
    await regular.until(f => f.phase === "waiting");
    const run = rooms.verify();
    assert(run.ok);
    const join = { type: "join", invite: run.invite } as const;
    const dropped = new WebSocket(url);
    await once(dropped, "open");
    const offer = once(dropped, "message");
    dropped.send(JSON.stringify(join));
    await offer;
    const lost = once(dropped, "close");
    dropped.close();
    await lost;
    const a = peer<Field>(url, join);
    await a.until(f => f.phase === "waiting");
    assert.equal(a.frame.slot, 0);
    assert.equal(a.seat.invite, undefined);
    const paused = once(events, "disconnect", { signal: t.signal });
    a.socket.terminate();
    await a.closed;
    await paused;
    const back = peer<Field>(url, { type: "resume", token: a.seat.token });
    await back.until(f => f.phase === "waiting");
    assert.equal(back.seat.invite, undefined);
    const b = peer<Field>(url, join);
    await b.until(f => f.phase === "playing");
    assert.equal(await peer(url, join).closed, 4001);
    const empty = { joined: true, moved: false, scored: false, resumed: false, connected: true };
    back.send({ x: -1, y: 0 });
    b.send({ x: 6, y: 4 }, 0);
    await b.until(f => f.tick >= 1);
    assert.deepEqual(run.progress().players, [empty, empty]);
    back.send({ x: 6, y: 4 });
    await b.until(f => f.state.birds[0]?.score === 1);
    assert.deepEqual(run.progress().players, [{ ...empty, moved: true, scored: true }, empty]);
    b.socket.terminate();
    await back.until(f => f.phase === "paused");
    assert.equal(run.progress().players[1]?.connected, false);
    const resumed = peer<Field>(url, { type: "resume", token: b.seat.token });
    await resumed.until(f => f.phase === "playing");
    assert.equal(run.progress().players[1]?.resumed, true);
    assert.equal(run.progress().players[0]?.resumed, false);
    assert(!JSON.stringify(rooms.list()).includes(run.invite));
    run.close();
    assert.equal(await resumed.closed, 4012);
    assert.equal(rooms.list().length, 1);
    assert.equal(rooms.list()[0]?.roomId, regular.seat.roomId);
  },
);

test("a score hook failure ends only its verification match", bounded, async t => {
  const { rooms, url } = await serve(
    t,
    createSeedDashRooms({
      verifyScore() {
        throw Error("private state");
      },
    }),
  );
  const run = rooms.verify();
  assert(run.ok);
  const join = { type: "join", invite: run.invite } as const;
  const pair = [peer(url, join), peer(url, join)];
  assert.deepEqual(await Promise.all(pair.map(p => p.closed)), [1011, 1011]);
  assert.equal(run.progress().closeCode, 1011);
  const normal = peer(url, { type: "create" });
  await normal.until(f => f.phase === "waiting");
  const invite = normal.seat.invite;
  assert(invite);
  await peer(url, { type: "join", invite }).until(f => f.tick > 0);
});

test("a verification of an open partial game tells the rules about each player", bounded, async t => {
  interface Crew {
    here: boolean[];
    score: number[];
    steps: number;
  }
  const crew: PrivateGame<Crew, number, { entities: unknown[]; critical: string[]; score: number[] }> = {
    slots: 2,
    tickMs: 20,
    initial: () => ({ here: [false, false], score: [0, 0], steps: 0 }),
    accepts: (x): x is number => x === 1,
    legal: (state, slot) => state.here[slot] === true,
    step: (state, inputs) => ({
      ...state,
      score: state.score.map((n, i) => n + (inputs[i] ?? 0)),
      steps: state.steps + 1,
    }),
    view: (state, slot) => ({
      entities: [],
      critical: state.steps === 1 ? ["seat " + slot] : [],
      score: state.score,
    }),
  };
  const { rooms, url } = await serve(
    t,
    createRoomHost(crew, health, {
      partial: true,
      roster: (state, slot, change) => ({ ...state, here: state.here.with(slot, change !== "disconnected") }),
      verifyScore: (before, after, slot) => (after.score[slot] ?? 0) > (before.score[slot] ?? 0),
    }),
  );
  const run = rooms.verify();
  assert(run.ok);
  const join = { type: "join", invite: run.invite } as const;
  const a = peer(url, join);
  const alone = await a.until(f => f.phase === "waiting");
  // A verification match still waits for both seats. The invite time belongs to an open roster.
  assert.deepEqual([alone.tick, alone.rosterV1], [0, undefined]);
  const b = peer(url, join);
  await Promise.all([a, b].map(p => p.until(f => f.phase === "playing" && f.tick > 0)));
  assert("retained" in a.frame && Array.isArray(a.frame.retained));
  assert.deepEqual(a.frame.retained, [{ tick: 1, events: ["seat 0"] }]);
  for (const player of [a, b]) player.send(1);
  await poll(() => run.progress().players.every(player => player.moved && player.scored));
  b.socket.terminate();
  await a.until(f => f.phase === "paused");
  const back = peer(url, { type: "resume", token: b.seat.token });
  await back.until(() => true);
  assert.equal(run.progress().players[1]?.resumed, true);
  run.close();
});

test("the private control channel isolates operators and expires an abandoned run", {
  ...bounded,
  skip: process.platform !== "linux",
}, async t => {
  const { rooms, host } = await serve(t);
  const path = "\0verify-" + randomUUID();
  const stop = await startControl(host, () => {}, path, "https://game.invalid");
  t.after(stop);
  const run = (action: VerifyAction, id = "a") => control(action, path, id.repeat(32)).then(JSON.parse);
  await assert.rejects(control("verify-start", path));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = await run("verify-start");
  assert.equal(first.origin, "https://game.invalid");
  assert.match(first.probe, /^[a-f0-9]{32}$/);
  assert.equal(first.invite, undefined);
  assert.deepEqual(await run("verify-route"), { code: "route" });
  assert.deepEqual(await run("verify-start", "b"), { code: "busy" });
  for (const action of ["verify-route", "verify-read", "verify-stop"] as const)
    assert.deepEqual(await run(action, "b"), { code: "missing" });
  assert(!JSON.stringify(await run("verify-read")).includes(first.probe));
  // Each request from the operator renews the lease of 20 seconds.
  const progress = await run("verify-read");
  assert.equal(progress.players.length, 2);
  for (const [action, expected] of [
    ["verify-read", progress],
    ["verify-route", { code: "route" }],
    ["verify-read", progress],
  ] as const) {
    t.mock.timers.tick(15000);
    assert.deepEqual(await run(action), expected);
    assert.equal(rooms.list().length, 1);
  }
  t.mock.timers.tick(20001);
  assert.equal(rooms.list().length, 0);
  assert.deepEqual(await run("verify-read"), { code: "missing" });
  const second = await run("verify-start", "b");
  assert.notEqual(first.probe, second.probe);
  assert.deepEqual(await run("verify-stop", "b"), { stopped: true });
  assert.deepEqual(rooms.list(), []);
});

test(
  "the verifier reports missing steps and cleans up on timeout, cancellation or bad control data",
  bounded,
  async t => {
    const { port } = await serve(t);
    const completed = {
      joined: true,
      moved: true,
      scored: true,
      resumed: true,
      connected: true,
      token: "secret",
    };
    const invite = "ABCD2345EFGH";
    for (const mode of [
      "ok",
      "timeout",
      "cancelled",
      "expired",
      "ended",
      "game",
      "control",
      "cleanup",
      "invite",
    ]) {
      const abort = new AbortController();
      const updates: string[] = [];
      const actions: VerifyAction[] = [];
      const result = await verifyPlayers(
        async () => ({
          port,
          async request(action) {
            actions.push(action);
            if (action === "verify-start") return { probe: "f".repeat(32) };
            if (action === "verify-route") return { invite };
            if (action === "verify-stop") return { stopped: mode !== "cleanup" };
            if (mode === "control") return { players: [completed, { ...completed, moved: "secret" }] };
            const closeCode =
              mode === "expired" ? 4003 : mode === "ended" ? 4004 : mode === "game" ? 1011 : undefined;
            return { closeCode, players: [completed, { ...completed, resumed: mode !== "timeout" }] };
          },
        }),
        150,
        abort.signal,
        async (url, code) => {
          assert.equal(code, invite);
          assert.equal(url, "http://127.0.0.1:" + port + "/");
          if (mode === "invite") throw Error("secret");
          if (mode === "cancelled") abort.abort();
        },
        message => updates.push(message),
      );
      assert.equal(result.ok ? "ok" : result.code, mode);
      if (!result.ok) assert(result.reason && result.nextStep);
      if (mode === "timeout") assert.match(updates.join(" "), /Reload/);
      assert.equal(actions.at(-1), "verify-stop");
      assert.doesNotMatch(JSON.stringify([result, updates]), /secret|ABCD2345EFGH/);
    }
  },
);

test("host and network failures cannot publish an invitation", bounded, async t => {
  const show = async () => assert.fail("unexpected invitation");
  const signal = t.signal;
  const error = await verifyPlayers(
    async () => {
      throw Error("secret");
    },
    1000,
    signal,
    show,
    () => {},
  );
  assert(!error.ok && error.code === "host");
  for (const path of ["/healthz", "/", "/client.js", "/play"]) {
    const host = createSeedDashRooms({ allowRequest: req => req.url !== path }, health);
    const { port } = await serve(t, host);
    const actions: VerifyAction[] = [];
    const result = await verifyPlayers(
      async () => ({
        port,
        async request(action) {
          actions.push(action);
          return action === "verify-start" ? { probe: "f".repeat(32) } : { stopped: true };
        },
      }),
      1000,
      signal,
      show,
      () => {},
    );
    assert(!result.ok && result.code === "network");
    assert.equal(result.path, path);
    assert.deepEqual(actions, ["verify-start", "verify-stop"]);
  }
});

test(
  "verify CLI separates help, usage and engine errors without echoing private arguments",
  bounded,
  async () => {
    const id = "a".repeat(64);
    for (const [args, exit] of [
      [["--help"], 0],
      [[], 2],
      [["secret"], 2],
      [[id, "--timeout", "1801"], 2],
      [[id, "--timeout", "0"], 2],
      [[id, "--timeout", "1.5"], 2],
      [[id, "--origin", "secret"], 2],
    ] as const) {
      const output = await invokeHere(["verify", ...args, "--json"]);
      const message = parseResult(output, exit);
      if (exit === 0) assert.match(message.help, /--invite-file/);
      assert(!JSON.stringify(output).includes("secret"));
    }
    const child = spawnSync(process.execPath, ["examples/cli.ts", "verify", id, "--json"], {
      encoding: "utf8",
      timeout: 4000,
      env: { ...process.env, PATH: "", DOCKER_HOST: "tcp://example.invalid:2375" },
    });
    assert.equal(child.status, 1, child.stderr);
    const failure = JSON.parse(child.stdout);
    assert.equal(failure.code, "host");
    assert(child.stderr.includes(failure.nextStep));
  },
);

test(
  "Tide Call counts a locked choice as a move and waits for the reveal to credit the winner",
  bounded,
  async t => {
    const { rooms, url } = await serve(t, createTideCallRooms());
    const run = rooms.verify();
    assert(run.ok);
    const join = { type: "join", invite: run.invite } as const;
    const a = peer<View>(url, join);
    await a.until(f => f.phase === "waiting");
    const b = peer<View>(url, join);
    await Promise.all([a, b].map(p => p.until(f => f.phase === "playing")));
    a.send(a.frame.state.actions[0]);
    await a.until(f => f.state.pending !== null);
    const first = run.progress();
    assert.deepEqual(
      first.players.map(p => p.moved),
      [true, false],
    );
    assert.deepEqual(
      first.players.map(p => p.scored),
      [false, false],
    );
    b.send(b.frame.state.actions[0]);
    const reveal = await b.until(f => f.state.last !== null);
    const players = run.progress().players;
    assert.deepEqual(
      players.map(p => p.moved),
      [true, true],
    );
    assert.deepEqual(
      players.map(p => p.scored),
      reveal.state.scores.map(n => n > 0),
    );
    assert(!JSON.stringify(players).includes(reveal.state.dealId));
    run.close();
  },
);

test("the verifier refuses a healthy route to another host before it shows the invite", {
  ...bounded,
  skip: process.platform !== "linux",
}, async t => {
  const target = await serve(t);
  const other = await serve(t);
  const path = "\0verify-" + randomUUID();
  t.after(await startControl(target.host, () => {}, path));
  for (const port of [other.port, target.port]) {
    let displayed = false;
    const id = randomUUID().replaceAll("-", "");
    const abort = new AbortController();
    const result = await verifyPlayers(
      async () => ({
        port,
        async request(action) {
          return JSON.parse(await control(action, path, id));
        },
      }),
      500,
      abort.signal,
      async () => {
        displayed = true;
        abort.abort();
      },
      () => {},
    );
    assert.equal(displayed, port === target.port);
    assert(!result.ok);
    assert.equal(result.code, port === target.port ? "cancelled" : "network");
    assert.equal(target.rooms.list().length, 0);
    assert.equal(other.rooms.list().length, 0);
  }
});

test("verification observes invite expiry before the timer callback runs", bounded, async t => {
  const { rooms } = await serve(t, createSeedDashRooms({ inviteMs: 1000 }));
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const run = rooms.verify();
  assert(run.ok);
  now = 999;
  assert.equal(run.progress().closeCode, undefined);
  now = 1000;
  assert.equal(run.progress().closeCode, 4003);
  assert.deepEqual(rooms.list(), []);
});

test("a room that closes during the route check never releases its invite", {
  ...bounded,
  skip: process.platform !== "linux",
}, async t => {
  for (const code of ["expired", "ended"]) {
    const events = new EventTarget();
    const closed = once(events, "closed", { signal: t.signal });
    const { host, rooms, port } = await serve(
      t,
      createSeedDashRooms(
        {
          inviteMs: code === "expired" ? 20 : 300_000,
          onEvent(event) {
            if (event.type === "closed") events.dispatchEvent(new Event("closed"));
          },
        },
        health,
      ),
    );
    const path = "\0verify-" + randomUUID();
    t.after(await startControl(host, () => {}, path));
    const id = randomUUID().replaceAll("-", "");
    let displayed = false;
    let proof: unknown;
    const result = await verifyPlayers(
      async () => ({
        port,
        async request(action) {
          if (action === "verify-route") {
            const room = rooms.list()[0];
            if (code === "ended" && room) rooms.close(room.roomId);
            await closed;
          }
          const reply = JSON.parse(await control(action, path, id));
          if (action === "verify-route") proof = reply;
          return reply;
        },
      }),
      500,
      t.signal,
      async () => {
        displayed = true;
      },
      () => {},
    );
    assert.equal(displayed, false);
    assert.deepEqual(proof, { code });
    assert.equal(result.checks.network, true);
    assert(!result.ok);
    assert.equal(result.code, code);
    assert.deepEqual(rooms.list(), []);
  }
});

test("empty, oversized and truncated assets fail on the affected path", bounded, async t => {
  for (const mode of ["empty", "oversized", "truncated"]) {
    const server = createServer((req, res) => {
      if (req.url === "/healthz")
        return res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
      if (req.url === "/" && mode !== "empty")
        return res.writeHead(200, { "Content-Type": "text/html" }).end("<main>");
      res.writeHead(200, {
        "Content-Type": req.url === "/" ? "text/html" : "text/javascript",
        Connection: "close",
        ...(mode === "truncated" ? { "Content-Length": 99 } : {}),
      });
      res.end(mode === "empty" ? "" : mode === "truncated" ? "partial" : "x".repeat(8 * 1024 * 1024 + 1));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
    });
    const address = server.address();
    assert(address && typeof address === "object");
    const result = await verifyPlayers(
      async () => ({
        port: address.port,
        async request(action) {
          return action === "verify-start" ? { probe: "f".repeat(32) } : { stopped: true };
        },
      }),
      1000,
      t.signal,
      async () => assert.fail(),
      () => {},
    );
    assert(!result.ok && result.code === "network");
    assert.equal(result.path, mode === "empty" ? "/" : "/client.js");
  }
});

test("a lost verification start reply triggers a stop for the same run", bounded, async t => {
  for (const missing of [true, false]) {
    const actions: VerifyAction[] = [];
    const result = await verifyPlayers(
      async () => ({
        port: 1234,
        async request(action) {
          actions.push(action);
          if (action === "verify-start") throw Error("lost response");
          return missing ? { code: "missing" } : { stopped: true };
        },
      }),
      500,
      t.signal,
      async () => assert.fail(),
      () => {},
    );
    assert(!result.ok && result.code === "control");
    assert.deepEqual(actions, ["verify-start", "verify-stop"]);
  }
});

test("verification samples both seats at the end of the last poll interval", bounded, async t => {
  const { port } = await serve(t);
  let reads = 0;
  const player = { joined: true, moved: true, scored: true, resumed: true, connected: true };
  const result = await verifyPlayers(
    async () => ({
      port,
      async request(action) {
        if (action === "verify-start") return { probe: "f".repeat(32) };
        if (action === "verify-route") return { invite: "ABCD2345EFGH" };
        if (action === "verify-stop") return { stopped: true };
        return { players: [player, { ...player, resumed: ++reads >= 2 }] };
      },
    }),
    100,
    t.signal,
    async () => {},
    () => {},
  );
  assert(result.ok);
  assert.equal(reads, 2);
});

test("the deadline cancels a slow read before one final sample", bounded, async t => {
  const { port } = await serve(t);
  const player = { joined: true, moved: true, scored: true, resumed: true, connected: true };
  let reads = 0;
  let late = false;
  const result = await verifyPlayers(
    async () => ({
      port,
      async request(action, signal) {
        if (action === "verify-start") return { probe: "f".repeat(32) };
        if (action === "verify-route") return { invite: "ABCD2345EFGH" };
        if (action === "verify-stop") return { stopped: true };
        if (++reads === 1) {
          await delay(500, undefined, { signal });
          late = true;
          return { players: [player, { ...player, resumed: false }] };
        }
        signal?.throwIfAborted();
        return { players: [player, { ...player, resumed: late }] };
      },
    }),
    50,
    t.signal,
    async () => {},
    () => {},
  );
  assert(!result.ok && result.code === "timeout");
  assert.equal(late, false);
  assert.equal(reads, 2);
  assert.equal(result.checks.players[1]?.resumed, false);
});

test("local verification uses the same default port as the browser Origin", () => {
  assert.equal(verificationOrigin(80), "http://127.0.0.1");
  assert.equal(verificationOrigin(8080), "http://127.0.0.1:8080");
});
