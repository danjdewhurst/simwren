import assert from "node:assert/strict";
import test from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { generateLayout, type LayoutPlan } from "../src/layout.ts";
import { parseLevel } from "../src/level3d.ts";
import { parseProject, projectLevel } from "../src/project3d.ts";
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
    "99d0d393f452",
    "212a10db4223",
    "1d1745f1d5e3",
    "973a242303ed",
    "3b32c0ba0038",
    "1f7cf7ac8d51",
  ]);
});

test("neighbouring seeds move the start to every site", () => {
  const starts = Array.from({ length: 64 }, (_, seed) => {
    const [first] = runLayout(seed).result.sites;
    return `${first?.x},${first?.z}`;
  });
  assert.equal(new Set(starts).size, 9);
  assert.ok(starts.filter((start, seed) => start !== starts[seed - 1]).length > 48, String(starts));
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

test("a layout seed survives rename and project reload only as valid level metadata", () => {
  const level = { ...runLayout(0).result.level, name: "Old fort" };
  const project = parseProject(JSON.parse(JSON.stringify(parseProject(level))));
  assert.equal(projectLevel(project).layoutSeed, 0);
  assert.equal(projectLevel(project).name, "Old fort");
  assert(!("layoutSeed" in parseLevel(sample)));
  for (const layoutSeed of [-1, 0.5, 2 ** 32])
    assert.throws(() => parseLevel({ ...level, layoutSeed }), /layoutSeed/);
  assert.throws(() => parseProject({ ...project, layoutSeed: 42 }), /level fields/);
});

test("only used model IDs matter and malformed IDs give bounded diagnostics", () => {
  const plots = { ...plan, rooms: 0, budget: 0, wall: "missing" };
  assert(generateLayout(plots, sample.assets).ok);
  const bad = generateLayout({ ...plan, wall: "x".repeat(100000) }, sample.assets);
  assert(!bad.ok);
  assert.match(bad.constraint, /model ID/);
  assert(bad.constraint.length < 100);
});

test("all room grid edges have open gates and both starts reach all nine centres", () => {
  const grid = generateLayout(
    { ...plan, rooms: 9, plots: 0, paths: "grid", budget: 0, landmarks: [] },
    sample.assets,
  );
  assert(grid.ok);
  const expected: number[][] = [];
  for (const [i, a] of grid.sites.entries())
    for (const [j, b] of grid.sites.entries()) {
      if (i >= j) continue;
      const dx = b.x - a.x,
        dz = b.z - a.z;
      if (!((!dx && Math.abs(dz) === 5) || (!dz && Math.abs(dx) === 6))) continue;
      expected.push([i, j]);
      for (let k = 1; k < Math.abs(dx || dz); k++)
        assert(
          !grid.level.objects.some(o => o.x === a.x + k * Math.sign(dx) && o.z === a.z + k * Math.sign(dz)),
        );
    }
  assert.equal(expected.length, 12);
  assert.deepEqual(grid.paths, expected);
  const gems = grid.sites.map(({ x, z }) => ({ x, z }));
  for (const spawns of [grid.level.spawns, [...grid.level.spawns].reverse()])
    inspectLayout(parseLevel({ ...grid.level, spawns, gems }));
});
