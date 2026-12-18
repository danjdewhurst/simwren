import assert from "node:assert/strict";
import test from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { generateLayout, type LayoutPlan } from "../src/layout.ts";
import { inspectLayout, plan, runLayout, seeds } from "./layout-corpus.ts";

test("layout corpus replays to victory with stable level hashes", () => {
  const hashes = seeds.map(seed => {
    const { result, ms } = runLayout(seed);
    assert.deepEqual(result, runLayout(seed).result);
    assert.deepEqual(
      result.landmarks.map(p => p.asset),
      plan.landmarks,
    );
    assert.equal(result.encounters.length, plan.budget);
    assert.equal(result.paths.length, result.sites.length - 1);
    const { hash, commands } = inspectLayout(result.level);
    console.log({ seed, hash, ticks: commands.length, ms });
    return hash.slice(0, 12);
  });
  assert.deepEqual(hashes, [
    "ad5e08c33dc6",
    "9f8039e544b3",
    "fda6d65b74de",
    "819c063ef367",
    "4a79466c555e",
    "14b641627e7e",
  ]);
});

test("grid connects all adjacent plots and always supplies a goal", () => {
  const input: LayoutPlan = { ...plan, rooms: 0, plots: 9, landmarks: [], budget: 0, paths: "grid" };
  const before = structuredClone({ input, assets: sample.assets });
  const result = generateLayout(input, sample.assets);
  assert(result.ok);
  assert.equal(result.paths.length, 12);
  assert.equal(result.level.gems.length, 1);
  inspectLayout(result.level);
  assert.deepEqual({ input, assets: sample.assets }, before);
});

test("unsatisfied constraints identify the seed and cause without retries", () => {
  for (const [change, why] of [
    [{ seed: -1 }, /seed/],
    [{ seed: 2 ** 32 }, /seed/],
    [{ rooms: 8 }, /rooms/],
    [{ plots: 0.5 }, /plots/],
    [{ paths: "none" }, /paths/],
    [{ budget: 6 }, /encounter/],
    [{ budget: -1 }, /encounter/],
    [{ landmarks: ["missing"] }, /missing/],
    [{ landmarks: Array(6).fill("oak") }, /landmark/],
    [{ rooms: 9, plots: 0, budget: 9 }, /128/],
  ] as const) {
    const input = { ...plan, ...change } as LayoutPlan;
    const result = generateLayout(input, sample.assets);
    assert(!result.ok);
    assert.equal(result.seed, input.seed);
    assert.match(result.constraint, why);
  }
  const large = generateLayout(
    plan,
    sample.assets.map(a => ({ ...a, width: 2 })),
  );
  assert(!large.ok);
  assert.match(large.constraint, /rock/);
});
