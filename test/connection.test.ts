import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { type WebSocket as Peer, WebSocketServer } from "ws";
import { connect } from "../src/client/connection.ts";
import type { Game, Snapshot } from "../src/game.ts";
import { createHost } from "../src/server/host.ts";
import { runBots } from "../src/testing/runner.ts";
import { stubReportError } from "./report-error.ts";

const generic = "Could not render the room snapshot. Check the host and client versions.";

async function listen(t: TestContext) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/play" });
  t.after(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
    Reflect.deleteProperty(globalThis, "location");
  });
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://127.0.0.1:" + address.port + "/"),
  });
  return server;
}

test("the browser connection closes on invalid envelopes without logging the private payload", {
  timeout: 5000,
}, async t => {
  const server = await listen(t);
  const reported = stubReportError(t);
  const failure = new Error("Invalid view");
  const diagnostics: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => diagnostics.push(args));
  const frame = { slot: 0, connected: [true, false], state: null };
  const ready = once(server, "connection", { signal: t.signal });
  const counts: number[] = [];
  let nested: number | false = false;
  const drawn = new EventTarget();
  const observed = connect(
    () => drawn.dispatchEvent(new Event("draw")),
    () => {},
    (dir, n) => {
      counts.push(n);
      if (dir === "tx" && counts.length === 1) nested = observed.send("next");
      throw new Error("observer failure");
    },
    () => {},
  );
  const [remote] = await ready;
  const notice = once(remote, "message", { signal: t.signal });
  remote.send(JSON.stringify(frame));
  await once(drawn, "draw", { signal: t.signal });
  assert.equal(counts.pop(), JSON.stringify(frame).length);
  observed.sendChat({ action: "join" }, undefined);
  assert.equal(observed.send("é"), 1);
  assert.equal(nested, 2);
  assert.deepEqual(counts, [4, 6]);
  assert.equal((await notice)[0].toString(), JSON.stringify("é"));
  observed.close();
  for (const bad of [
    "secret",
    null,
    { slot: 0, connected: [true] },
    { ...frame, slot: 1 },
    { ...frame, connected: [true, "secret"] },
    { ...frame, state: "secret" },
    { ...frame, tick: -1 },
    { ...frame, ack: "1" },
    { ...frame, tick: 1.5 },
    { ...frame, ack: 1.5 },
    { ...frame, tick: 2 ** 53 },
  ]) {
    const peer = once(server, "connection", { signal: t.signal });
    const received: Snapshot<unknown>[] = [];
    const closed = new EventTarget();
    const disconnected = once(closed, "disconnected", { signal: t.signal });
    const room = connect<unknown, number>(
      data => {
        if (data.state !== null) throw failure;
        received.push(data);
      },
      reason => closed.dispatchEvent(new Event(reason)),
    );
    const [socket] = await peer;
    socket.send(JSON.stringify(frame));
    const done = once(socket, "close", { signal: t.signal });
    socket.send(typeof bad === "string" ? bad : JSON.stringify(bad));
    const [code] = await done;
    assert.equal(code, 4002);
    await disconnected;
    assert.equal(room.send(1), false);
    assert.deepEqual(received, [frame]);
  }
  assert.equal(diagnostics.length, 10);
  for (const args of diagnostics) {
    assert.deepEqual(args, [generic]);
  }
  // Only the frame that reached draw has an error to report.
  assert.equal(reported.length, 1);
  assert.equal(reported[0], failure);
});

for (const kind of ["throws", "rejects"])
  for (const reporter of ["reportError", "console.error"])
    test(`a draw callback that ${kind} sends its error to ${reporter} once and closes`, {
      timeout: 5000,
    }, async t => {
      const server = await listen(t);
      // An error handler that closes the connection must not change the close code.
      const reported = stubReportError(t, reporter === "reportError", () => room.close());
      const logged: unknown[][] = [];
      t.mock.method(console, "error", (...args: unknown[]) => logged.push(args));
      const failure = new TypeError("score is undefined");
      const peer = once(server, "connection", { signal: t.signal });
      let room: { close(): void };
      const closed = new Promise<string>(resolve => {
        room = connect(() => {
          if (kind === "throws") throw failure;
          return Promise.reject(failure);
        }, resolve);
      });
      const [socket] = await peer;
      const done = once(socket, "close", { signal: t.signal });
      socket.send(JSON.stringify({ slot: 0, connected: [true], state: null }));
      const [code, text] = await done;
      assert.equal(code, 4002);
      assert.equal(text.toString(), "Invalid snapshot");
      assert.equal(await closed, "disconnected");
      const errors = reporter === "reportError" ? reported : logged.shift();
      assert.equal(errors?.length, 1);
      assert.equal(errors[0], failure);
      assert.deepEqual(logged, []);
    });

test("practice bots take real seats, answer once for each tick from their own view and stop alone", {
  timeout: 5000,
}, async t => {
  const server = await listen(t);
  const reported = stubReportError(t);
  t.mock.method(console, "error", () => {});
  const next = async () => (await once(server, "connection", { signal: t.signal }))[0] as Peer;
  const gone = (peer: Peer) => once(peer, "close", { signal: t.signal });
  const drawn = new EventTarget();
  const joined = next();
  const room = connect<string, string>(
    () => drawn.dispatchEvent(new Event("draw")),
    () => {},
  );
  const player = await joined;
  const failure = new Error("A broken bot");
  const seen: unknown[][] = [];
  const practice = room.practice(
    [0, 1, 2].map(slot => (view, tick) => {
      seen.push([slot, view, tick]);
      if (view === "broken") throw failure;
      return view === "wait" ? null : `move ${tick}`;
    }),
  );
  const show = async (connected: boolean[]) => {
    const draw = once(drawn, "draw", { signal: t.signal });
    player.send(JSON.stringify({ slot: 0, connected, state: "mine" }));
    await draw;
  };
  const frame = (slot: number, state: string, tick: number) =>
    JSON.stringify({ slot, connected: [true, true, true], state, tick });

  assert.equal(practice.start(), false, "No seat is known before the first snapshot");
  await show([true, true, true]);
  assert.equal(practice.start(), false, "The room is full");
  assert.equal(practice.active, 0);
  await show([true, false, false]);

  const bots: Peer[] = [];
  for (const active of [1, 2]) {
    const peer = next();
    assert.equal(practice.start(), true);
    assert.equal(practice.active, active);
    bots.push(await peer);
  }
  const [first, second] = bots;
  assert(first && second);
  const moves: string[] = [];
  first.on("message", data => moves.push(String(data)));
  const answered = once(first, "message", { signal: t.signal });
  // The same tick arrives twice, for example when another seat changes.
  for (const [state, tick] of [
    ["wait", 1],
    ["go", 2],
    ["go", 2],
  ] as const)
    first.send(frame(2, state, tick));
  await answered;
  const again = once(first, "message", { signal: t.signal });
  first.send(frame(2, "go", 3));
  await again;
  // A bot gets the tick of the next step, as in a playtest and with dev --bots.
  assert.deepEqual(moves, ['"move 3"', '"move 4"']);
  assert.deepEqual(seen, [
    [2, "wait", 2],
    [2, "go", 3],
    [2, "go", 4],
  ]);

  const broken = gone(second);
  second.send(frame(1, "broken", 3));
  await broken;
  assert.deepEqual(reported, [failure]);
  assert.equal(first.readyState, 1);
  assert.equal(player.readyState, 1);
  assert.equal(practice.active, 1);

  const stopped = gone(first);
  practice.stop();
  assert.equal(practice.active, 0);
  await stopped;
  assert.equal(player.readyState, 1);

  // The bots never outlive the player's own connection.
  const last = next();
  assert.equal(practice.start(), true);
  const orphan = gone(await last);
  player.close();
  await orphan;
  assert.equal(practice.active, 0);
  assert.equal(practice.start(), false);
});

test("a practice bot gets the same views and ticks as in a playtest", { timeout: 5000 }, async t => {
  type State = { steps: number };
  const game: Game<State, 1> = {
    slots: 2,
    tickMs: 100,
    requireFullRoom: true,
    initial: () => ({ steps: 0 }),
    accepts: (value): value is 1 => value === 1,
    step: ({ steps }) => ({ steps: steps + 1 }),
  };
  const calls = () => {
    const seen: [number, number][] = [];
    const bot = ({ steps }: State, tick: number) => {
      seen.push([steps, tick]);
      return null;
    };
    return { seen, bot };
  };
  const headless = calls();
  runBots(game, { bots: [headless.bot, () => null], maxTicks: 3, done: ({ steps }) => steps === 3 });
  assert.deepEqual(headless.seen, [
    [0, 1],
    [1, 2],
    [2, 3],
  ]);

  const { server, sockets } = createHost(game, {});
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    server.close();
    Reflect.deleteProperty(globalThis, "location");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL(`http://127.0.0.1:${address.port}/`),
  });
  const live = calls();
  const progress = new EventTarget();
  const ready = once(progress, "ready", { signal: t.signal });
  const played = once(progress, "played", { signal: t.signal });
  const room = connect<State, 1>(
    ({ state }) => {
      progress.dispatchEvent(new Event("ready"));
      if (state.steps > 3) progress.dispatchEvent(new Event("played"));
    },
    () => {},
  );
  const practice = room.practice([() => null, live.bot]);
  await ready;
  assert.equal(practice.start(), true);
  await played;
  practice.stop();
  // A slow page can miss a tick, but each view keeps its tick.
  assert(live.seen.length > 0);
  for (const [steps, tick] of live.seen) assert.equal(tick, steps + 1);
});

test("a page reports a connection that fails without a close, but not a page that slept or a silent host", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** A dead network path. No message arrives and the close handshake never ends. */
  class Silent {
    static readonly OPEN = 1;
    readyState = 1;
    onmessage?: (event: { data: string }) => void;
    close() {
      this.readyState = 2;
    }
    constructor() {
      sockets.push(this);
    }
  }
  const sockets: Silent[] = [];
  t.mock.property(globalThis, "WebSocket", Silent as unknown as typeof WebSocket);
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://127.0.0.1/"),
  });
  t.after(() => Reflect.deleteProperty(globalThis, "location"));
  const drawn: number[] = [];
  const closed: string[] = [];
  const room = connect<number, number>(
    ({ state }) => drawn.push(state),
    reason => closed.push(reason),
  );
  const [socket] = sockets;
  assert(socket);
  const receive = (state: number, ack?: number) =>
    socket.onmessage?.({ data: JSON.stringify({ slot: 0, connected: [true], state, ack }) });
  // A custom host without `ack` can send snapshots only on change.
  receive(1);
  t.mock.timers.tick(3_600_000);
  t.mock.timers.tick(3_600_000);
  assert.deepEqual([closed, socket.readyState], [[], 1]);
  // An SDK host repeats the snapshot of a quiet room after 30 seconds at most.
  receive(1, 0);
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(30_000);
    receive(1, 0);
  }
  // A late timer runs before the message that waited in a page that slept.
  t.mock.timers.tick(35_000);
  receive(2, 0);
  t.mock.timers.tick(35_000);
  t.mock.timers.tick(9_999);
  assert.deepEqual([closed, drawn.at(-1), socket.readyState], [[], 2, 1]);
  t.mock.timers.tick(1);
  assert.deepEqual([closed, socket.readyState, room.send(1)], [["disconnected"], 2, false]);
});
