import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { atan2, cos, sin } from "../src/physics.ts";
import { createRandom } from "../src/random.ts";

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
