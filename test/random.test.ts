import assert from "node:assert/strict";
import test from "node:test";
import { type Game, simulate } from "../src/game.ts";
import { createRandom } from "../src/random.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";
import { replayTrace } from "../src/testing/replay.ts";

test("a seed always gives the published sequence", () => {
  const random = createRandom(1);
  // Changing these values breaks saved games and recorded traces.
  assert.deepEqual(
    [random.next(), random.next(), random.next()].map(value => value * 2 ** 32),
    [2693262067, 11749833, 2265367787],
  );
  assert.equal(random.state, (1 + 3 * 0x6d2b79f5) % 2 ** 32);
  const last = createRandom(0xffffffff);
  assert(last.next() < 1 && Number.isInteger(last.state));
});

test("a stored position continues the sequence without changing earlier state", () => {
  const whole = createRandom(42);
  const expected = Array.from({ length: 6 }, () => whole.integer(100));
  const first = createRandom(42);
  const actual = Array.from({ length: 3 }, () => first.integer(100));
  const saved = first.state;
  for (let count = 0; count < 2; count++) {
    const resumed = createRandom(JSON.parse(JSON.stringify(saved)));
    assert.deepEqual([...actual, ...Array.from({ length: 3 }, () => resumed.integer(100))], expected);
  }
  assert.equal(first.state, saved);
});

test("nearby seeds give independent draws and each result is equally likely", () => {
  const faces = Array<number>(6).fill(0);
  for (let seed = 0; seed < 6000; seed++) {
    const face = createRandom(seed).integer(6);
    faces[face] = (faces[face] ?? 0) + 1;
  }
  for (const count of faces) assert(Math.abs(count - 1000) < 150, String(faces));

  const orders = new Map<string, number>();
  const random = createRandom(7);
  for (let count = 0; count < 6000; count++) {
    const order = random.shuffle(["a", "b", "c"]).join("");
    orders.set(order, (orders.get(order) ?? 0) + 1);
  }
  assert.equal(orders.size, 6);
  for (const count of orders.values()) assert(Math.abs(count - 1000) < 150, String([...orders]));
});

test("shuffle and pick leave their list unchanged", () => {
  const cards = Object.freeze([1, 2, 3, 4, 5]);
  const random = createRandom(3);
  const shuffled = random.shuffle(cards);
  assert.notEqual(shuffled, cards);
  assert.deepEqual(shuffled.toSorted(), [1, 2, 3, 4, 5]);
  assert(cards.includes(random.pick(cards)));
  const { state } = random;
  assert.deepEqual(random.shuffle([]), []);
  assert.equal(random.state, state);
});

test("invalid seeds, limits and empty lists fail before a draw", () => {
  for (const seed of [-1, 0.5, NaN, Infinity, 2 ** 32, "1", undefined])
    assert.throws(() => createRandom(seed as number), RangeError);
  assert(Object.is(createRandom(-0).state, 0));
  const random = createRandom(5);
  for (const limit of [0, -1, 1.5, NaN, 2 ** 32 + 1]) assert.throws(() => random.integer(limit), RangeError);
  assert.throws(() => random.pick([]), RangeError);
  assert.equal(random.state, 5);
});

test("a game that stores the position replays every draw", () => {
  interface Dice {
    rolls: number[];
    random: number;
  }
  const game: Game<Dice, "roll"> = {
    slots: 1,
    tickMs: 100,
    initial: () => ({ rolls: [], random: 9 }),
    accepts: (value): value is "roll" => value === "roll",
    step(state, [input]) {
      if (!input) return state;
      const random = createRandom(state.random);
      const roll = random.integer(6) + 1;
      return { rolls: [...state.rolls, roll], random: random.state };
    },
  };
  const recorder = createTraceRecorder<Dice, "roll">("dice", "1", game.initial());
  const frames = [["roll"], [null], ["roll"], ["roll"]] as const;
  for (let tick = 1; tick <= frames.length; tick++)
    recorder.record(frames[tick - 1] ?? [], simulate(game, frames.slice(0, tick)));
  assert(replayTrace(game, recorder.snapshot(), "1").ok);
});
