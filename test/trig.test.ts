import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";
import { bots } from "../examples/harbour/bot.ts";
import { game } from "../examples/harbour/game.ts";
import { atan2, cos, sin } from "../src/physics.ts";
import { createRandom } from "../src/random.ts";
import { createVehicle, type VehicleConfig } from "../src/vehicles.ts";

const short = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

test("sine, cosine and angles agree with Math to 15 decimals", () => {
  const { next } = createRandom(7);
  const near = (actual: number, expected: number, label: string) =>
    assert.ok(Math.abs(actual - expected) < 1e-15, `${label}: ${actual} and ${expected}`);
  const angles = [1, 8, 1000, 2e6].flatMap(size => Array.from({ length: 8000 }, () => (next() - 0.5) * size));
  // Next to each quarter turn, one of the results is almost 0 and loses digits first.
  for (let quarter = -2000; quarter <= 2000; quarter++) angles.push((quarter * Math.PI) / 2);
  for (const angle of angles) {
    near(sin(angle), Math.sin(angle), `sin(${angle})`);
    near(cos(angle), Math.cos(angle), `cos(${angle})`);
  }
  for (let i = 0; i < 30_000; i++) {
    const [y, x] = [(next() - 0.5) * 10 ** (i % 5), next() - 0.5];
    near(atan2(y, x), Math.atan2(y, x), `atan2(${y}, ${x})`);
  }
});

test("exact directions and special values", () => {
  const { PI } = Math;
  for (const [y, x, angle] of [
    [0, 1, 0],
    [1, 1, PI / 4],
    [1, 0, PI / 2],
    [1, -1, (3 * PI) / 4],
    [0, -1, PI],
    [-1, -1, (-3 * PI) / 4],
    [-1, 0, -PI / 2],
    [-1, 1, -PI / 4],
    [0, 0, 0],
    [1e-300, 1e-300, PI / 4],
  ] as const)
    assert.equal(atan2(y, x), angle, `atan2(${y}, ${x})`);
  assert.deepEqual([sin(0), cos(0), sin(PI / 2), cos(PI)], [0, 1, 1, -1]);
  // JSON loses the sign of -0, so no result has it.
  for (const zero of [sin(-0), atan2(-0, 1), atan2(0, -0), atan2(-0, 0)]) assert.ok(Object.is(zero, 0));
  assert.equal(atan2(-0, -1), PI);
  // The error of a very large angle stays below the distance to the next number.
  for (const angle of [1e7, -3.3e9, 1e12])
    assert.ok(Math.abs(sin(angle) - Math.sin(angle)) < Math.abs(angle) * 2 ** -53);
  for (const angle of [Number.NaN, Infinity, -Infinity])
    assert.deepEqual([sin(angle), cos(angle)], [NaN, NaN]);
  assert.deepEqual([atan2(NaN, 1), atan2(1, NaN), atan2(Infinity, 1)], [NaN, NaN, NaN]);
});

test("angles of extreme points keep their digits", () => {
  const { next } = createRandom(9);
  for (const size of [Number.MAX_VALUE, 1e308, 1e301, 1e-290, 1e-307, 1e-309])
    for (let i = 0; i < 2000; i++) {
      const [y, x] = [(next() * 2 - 1) * size, (next() * 2 - 1) * size];
      const [actual, expected] = [atan2(y, x), Math.atan2(y, x)];
      assert.ok(Math.abs(actual - expected) < 1e-15, `atan2(${y}, ${x}): ${actual} and ${expected}`);
    }
  const [tiny, huge] = [Number.MIN_VALUE, Number.MAX_VALUE];
  assert.deepEqual([atan2(huge, huge), atan2(tiny, -tiny)], [Math.PI / 4, (3 * Math.PI) / 4]);
  assert.equal(atan2(3 * tiny, 4 * tiny), atan2(3, 4));
  assert.deepEqual([atan2(tiny, huge), atan2(huge, tiny)], [0, Math.PI / 2]);
});

// These values come from Node on arm64 and match Node on x64. A trace must replay on both. A change here is a
// breaking change, so use "!" and write upgrade steps.
test("the last digits are the same on every processor", () => {
  const { next } = createRandom(8);
  const values = Array.from({ length: 20_000 }, () => {
    const [a, b] = [(next() - 0.5) * 200, (next() - 0.5) * 200];
    return [sin(a), cos(a), atan2(a, b)];
  });
  assert.equal(short(JSON.stringify(values)), "8c289eb4370df324");
});

test("vehicles that turn at random follow the recorded course on every processor", () => {
  const base = { seats: 1, acceleration: 12, drag: 0.5 };
  const kinds: VehicleConfig[] = [
    { ...base, kind: "car", suspension: 64, traction: 0.85 },
    { ...base, kind: "boat", buoyancy: 32 },
    { ...base, kind: "aircraft", lift: 0.018 },
  ];
  const here = { x: 0, y: 0, z: 0 };
  const hashes = kinds.map(config => {
    const vehicle = createVehicle(config, { surface: () => 0, exitHeight: () => null });
    const states = [];
    for (let seed = 0; seed < 8; seed++) {
      const { next } = createRandom(seed);
      let state = vehicle.step(vehicle.initial(here), [here], [{ type: "seat", seat: 0 }]);
      for (let tick = 0; tick < 1200; tick++) {
        state = vehicle.step(state, [here], [{ type: "drive", throttle: next(), steer: next(), pitch: 0 }]);
        states.push(state);
      }
    }
    return short(JSON.stringify(states));
  });
  assert.deepEqual(hashes, ["b0b3966ed28fe993", "0bd74955c1836222", "0b6e551e73e6c591"]);
});

test("a Harbour Run race matches its recorded states on every processor", () => {
  const recorded = JSON.parse(readFileSync("test/fixtures/harbour-race.json", "utf8"));
  let state = game.initial();
  const states = [state];
  while (state.winner === null) {
    assert.ok(states.length < 2000, "The race has no winner");
    state = game.step(
      state,
      bots.map(bot => bot(state)),
    );
    states.push(state);
  }
  // The states show where a difference starts, and the hash covers each tick between them.
  assert.deepEqual(
    { states: states.filter((_, tick) => tick % 60 === 0), sha256: short(JSON.stringify(states)) },
    recorded,
  );
});

test("no game rule stores the result of a function that differs between processors", () => {
  const rules = [
    ...globSync("src/*.ts").filter(file => file !== "src/balance.ts"),
    ...globSync("{examples,templates}/**/game.ts"),
    "examples/lantern-yard/aim.ts",
    "examples/studio/behaviour.ts",
    "examples/studio/navigation.ts",
    "examples/studio/simulation.ts",
    "examples/vehicles/courses.ts",
  ];
  const unsafe = /Math\.(a?(sin|cos|tan)h?|atan2|exp|expm1|log|log2|log10|log1p|pow|cbrt)\b/;
  for (const file of rules)
    for (const [i, line] of readFileSync(file, "utf8").split("\n").entries())
      if (!line.trimStart().startsWith("//")) assert.doesNotMatch(line, unsafe, `${file}:${i + 1}`);
});
