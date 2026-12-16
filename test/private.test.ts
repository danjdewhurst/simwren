import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { WebSocket } from "ws";
import { type Game, type Rules, type PrivateGame, simulate } from "../src/game.ts";
import { attachRoom } from "../src/server.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { runBots } from "../src/testing/runner.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";

type State = { secret: string; hands: number[]; turn: number; played: readonly (number | null)[] };
type View = { mine: number; turn: number } | null;

// Erasing the view type must not let callers register a bot that expects full state.
type AssertFalse<T extends false> = T;
export type RulesNeedNarrowing = AssertFalse<Rules<State, number> extends Game<State, number> ? true : false>;

// Compile-only regression. Removing a private projection through a generic alias exposes full state.
export function cannotRemoveView(rules: Rules<State, number>) {
  // @ts-expect-error A projection remains read-only even after its return type is erased.
  delete rules.view;
}

// The next legal command changes each turn. A null view hides everything after the first turn.
const game: PrivateGame<State, number, View> = {
  slots: 2,
  tickMs: 50,
  initial: () => ({ secret: "server only", hands: [17, 23], turn: 1, played: [] }),
  accepts: (input): input is number => Number.isSafeInteger(input),
  legal: (state, slot, input) => state.turn === 1 && input === state.hands[slot],
  view(state, slot) {
    const mine = state.hands[slot];
    assert(mine !== undefined);
    return state.turn === 1 ? { mine, turn: state.turn } : null;
  },
  step: (state, inputs) => ({ ...state, turn: state.turn + 1, played: inputs }),
};

test("bots see just their view and the developer can replay the entire state", () => {
  const recorder = createTraceRecorder<State, number>("private", "1", game.initial());
  const seen: View[] = [];
  const result = runBots(game, {
    bots: [
      view => {
        seen.push(view);
        return view?.mine ?? null;
      },
      view => {
        seen.push(view);
        return view?.mine ?? null;
      },
    ],
    maxTicks: 2,
    done: state => state.turn === 3,
    onStep: recorder.record,
  });
  assert(result.ok);
  assert.deepEqual(seen, [{ mine: 17, turn: 1 }, { mine: 23, turn: 1 }, null, null]);
  const trace = recorder.snapshot();
  assert.deepEqual(trace.steps[0]?.inputs, [17, 23]);
  assert.equal(trace.steps[0]?.expectedState.secret, "server only");
  assert.deepEqual(trace.steps[1]?.expectedState, result.state);
  assert(replayTrace(game, trace, "1").ok);
});

test("all headless paths reject structurally valid wrong-slot and late commands before step", () => {
  for (const frames of [
    [[23, null]],
    [
      [17, null],
      [17, null],
    ],
  ]) {
    let calls = 0;
    const counted: typeof game = {
      ...game,
      step(state, inputs) {
        calls++;
        return game.step(state, inputs);
      },
    };
    assert.throws(() => simulate(counted, frames), /slot 0/);
    assert.equal(calls, frames.length - 1);
    calls = 0;
    const run = runBots(counted, {
      bots: [(_, tick) => frames[tick - 1]?.[0] ?? null, () => null],
      maxTicks: 2,
      done: () => false,
    });
    assert(!run.ok);
    assert.equal(run.code, "input");
    assert.equal(run.tick, frames.length);
    assert.equal(calls, frames.length - 1);
    calls = 0;
    const recorder = createTraceRecorder<State, number>("private", "1", game.initial());
    let state = game.initial();
    for (const inputs of frames) {
      state = game.step(state, inputs);
      recorder.record(inputs, state);
    }
    const replay = replayTrace(counted, recorder.snapshot(), "1");
    assert(!replay.ok && replay.code === "input");
    assert.equal(replay.tick, frames.length);
    assert.equal(replay.slot, 0);
    assert.equal(calls, frames.length - 1);
  }
});

test("sparse frames and objects with numeric keys cannot bypass validation", () => {
  const object = JSON.parse('{"0":17,"1":null,"length":2}');
  assert.throws(() => simulate(game, [object]), /Invalid input/);
  assert.throws(() => simulate(game, [Array(2)]), /slot 0/);
  const inherited = Object.setPrototypeOf(Array(2), { 0: 17, 1: null });
  assert.throws(() => simulate(game, [inherited]), /slot 0/);
});

async function receive(socket: WebSocket) {
  const [message] = await once(socket, "message");
  return JSON.parse(message.toString());
}

test("private room projects every snapshot and ignores illegal replacements", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const server = createServer();
  const captures: State[] = [];
  const permissive: PrivateGame<State, number | null, View> = {
    ...game,
    accepts: (value): value is number | null => value === null || game.accepts(value),
    normalizeInput(input) {
      assert.notEqual(input, null);
      return input === 99 ? null : input;
    },
    legal: (state, slot, input) => input === null || (state.turn === 1 && input === state.hands[slot]),
  };
  const sockets = attachRoom(server, permissive, () => ({
    record: (_, state) => captures.push(state),
    finish() {},
  }));
  t.after(async () => {
    const closed = Promise.all([once(sockets, "close"), once(server, "close")]);
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    server.close();
    await closed;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const connect = () => new WebSocket(`ws://127.0.0.1:${address.port}/play`);
  const a = connect();
  const solo = { slot: 0, connected: [true, false], state: { mine: 17, turn: 1 }, tick: 0, ack: 0 };
  assert.deepEqual(await receive(a), solo);
  const b = connect();
  assert.deepEqual(await Promise.all([receive(a), receive(b)]), [
    { ...solo, connected: [true, true] },
    { slot: 1, connected: [true, true], state: { mine: 23, turn: 1 }, tick: 0, ack: 0 },
  ]);

  for (let i = 0; i < 2; i++) {
    a.send("17");
    a.send("23");
    a.send("null");
    a.send("99");
    b.send("17");
    const flushed = [once(a, "pong"), once(b, "pong")];
    a.ping();
    b.ping();
    await Promise.all(flushed);
    const messages = Promise.all([receive(a), receive(b)]);
    t.mock.timers.tick(game.tickMs);
    // Each acknowledgement counts every handled message, including rejected and replaced commands.
    assert.deepEqual(
      await messages,
      [0, 1].map(slot => ({
        slot,
        connected: [true, true],
        state: null,
        tick: i + 1,
        ack: (i + 1) * (slot ? 1 : 4),
      })),
    );
  }
  assert.deepEqual(
    captures.map(state => state.played),
    [
      [17, null],
      [null, null],
    ],
  );
  assert.equal(captures[0]?.secret, "server only");
  const reset = receive(a);
  b.close();
  // A new match starts at tick 0. The connection keeps its command count.
  assert.deepEqual(await reset, { ...solo, ack: 8 });
});

for (const inputPolicy of ["first", "last", undefined] as const) {
  test(`room keeps the ${inputPolicy ?? "default"} valid command per slot and tick`, {
    timeout: 5000,
  }, async t => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const rules: typeof game = {
      ...game,
      inputPolicy,
      normalizeInput: value => Math.min(value, 8),
      legal: (_state, _slot, value) => value >= 0,
    };
    const server = createServer();
    const recordings: ReturnType<typeof createTraceRecorder<State, number>>[] = [];
    const sockets = attachRoom(server, rules, initial => {
      const recorder = createTraceRecorder<State, number>("private", "1", initial);
      recordings.push(recorder);
      return { record: recorder.record, finish() {} };
    });
    t.after(async () => {
      const closed = Promise.all([once(sockets, "close"), once(server, "close")]);
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.close();
      await closed;
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const connect = () => new WebSocket(`ws://127.0.0.1:${address.port}/play`);
    async function submit(client: WebSocket, ...values: string[]) {
      for (const value of values) client.send(value);
      client.ping();
      await once(client, "pong");
    }
    const a = connect();
    await receive(a);
    await submit(a, "6");
    const b = connect();
    await Promise.all([receive(a), receive(b)]);
    await Promise.all([submit(a, "bad", "null", '"2"', "-1", "0", "4"), submit(b, "19", "1", "-1")]);
    t.mock.timers.tick(rules.tickMs);
    await submit(a, "3");
    t.mock.timers.tick(rules.tickMs);
    const trace = recordings[1]?.snapshot();
    assert(trace);
    assert.deepEqual(
      trace.steps.map(step => step.inputs),
      [inputPolicy === "first" ? [0, 8] : [4, 1], [3, null]],
    );
    assert(replayTrace(rules, trace, "1").ok);
  });
}
