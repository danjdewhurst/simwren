import assert from "node:assert/strict";
import test from "node:test";
import { createMatch } from "../examples/balance/race.ts";
import { runBalance, type BalanceConfig } from "../src/balance.ts";
import { replayTrace } from "../src/testing/index.ts";

const race = new URL("../examples/balance/race.ts", import.meta.url);
const config: BalanceConfig = {
  gameId: "race",
  rulesRevision: "1",
  variants: ["control", "head-start"],
  strategies: ["steady", "burst"],
  firstSeed: 1,
  pairs: 1000,
  maxTicks: 16,
};

test("mirrored batches isolate seat effects, with identical reports and traces across uneven shards", async () => {
  const { performance: one, ...serial } = await runBalance(race, config);
  const { performance: three, ...parallel } = await runBalance(race, config, 3);
  assert.deepEqual(serial, parallel);
  assert.equal(one.workers, 1);
  assert.equal(three.workers, 3);
  assert.equal(serial.matches, 4000);
  assert.deepEqual(serial.config, config);
  assert.ok(one.elapsedMs > 0);
  assert.equal(three.matchesPerSecond, 4000000 / three.elapsedMs);
  const [control, bias] = serial.results;
  assert.ok(control && bias);
  assert.deepEqual(
    control.seats.map(x => x.wins),
    [738, 738],
  );
  assert.deepEqual(
    control.strategies.map(x => x.wins),
    [0, 1476],
  );
  assert.equal(control.draws, 524);
  assert.equal(control.meanTicks, 10.534);
  assert.deepEqual(
    bias.seats.map(x => x.rate),
    [1, 0],
  );
  assert.deepEqual(
    bias.strategies.map(x => x.rate),
    [0.5, 0.5],
  );
  assert.deepEqual(bias.seats[0]?.interval95, [1 - Math.sqrt(Math.log(40) / 2000), 1]);
  for (const row of serial.results) {
    assert.equal(row.objectives, 2000);
    assert.equal(row.timeouts, 0);
    assert.deepEqual(
      row.samples.map(s => s.assignment.seats),
      [
        ["steady", "burst"],
        ["burst", "steady"],
      ],
    );
    for (const { assignment, trace } of row.samples) {
      assert.equal(assignment.seed, 1);
      assert.equal(assignment.variant, row.variant);
      assert.ok(trace.steps.length > 0);
      assert.ok(
        replayTrace(createMatch(assignment).game, JSON.parse(JSON.stringify(trace)), config.rulesRevision).ok,
      );
    }
  }
});

test("timeouts are separate from draws and objectives, with bounded traces", async () => {
  const report = await runBalance(
    race,
    { ...config, pairs: 1, firstSeed: 99, strategies: ["idle", "idle"], maxTicks: 2 },
    3,
  );
  assert.equal(report.performance.workers, 1);
  for (const row of report.results) {
    assert.equal(row.timeouts, 2);
    assert.equal(row.draws, 0);
    assert.equal(row.meanTicks, 2);
    assert.equal(row.objectiveRate, 0);
    assert.deepEqual(
      row.seats.map(x => x.wins),
      [0, 0],
    );
    assert.equal(row.samples[0]?.trace.steps.length, 2);
    assert.equal(row.samples[0]?.assignment.seed, 99);
  }
});

test("bad assignments and invalid bounds reject the batch", async () => {
  for (const invalid of [
    { pairs: 0 },
    { pairs: 1.1 },
    { firstSeed: 2 ** 32 - 1 },
    { maxTicks: 0 },
    { variants: ["a", "a"] },
    { strategies: ["", "b"] as const },
  ]) {
    await assert.rejects(runBalance(race, { ...config, ...invalid }));
  }
  await assert.rejects(runBalance(race, config, 0), RangeError);
  await assert.rejects(
    runBalance(race, { ...config, strategies: ["unknown", "steady"] }, 2),
    /seed.*unknown.*Select steady/,
  );
});

test("a rejected bot command aborts the batch before the step", async () => {
  const fixture = new URL(
    "data:text/javascript," +
      encodeURIComponent(`
   export function createMatch(){
     return {
       game:{slots:2,initial:()=>0,accepts:()=>false,step(){throw new Error("unexpected step")}},
       bots:[()=>null,()=>1],done:()=>false
     }
   }
 `),
  );
  await assert.rejects(runBalance(fixture, config), /Tick 1: Check the invalid command from bot in slot 1/);
});
