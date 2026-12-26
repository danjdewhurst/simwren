import assert from "node:assert/strict";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { createMatch } from "../examples/balance/race.ts";
import { type BalanceConfig, runBalance } from "../src/balance.ts";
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
  for (const invalid of [{ pairs: 0 }, { pairs: 1.1 }, { firstSeed: 2 ** 32 - 1 }, { maxTicks: 0 }]) {
    await assert.rejects(runBalance(race, { ...config, ...invalid }));
  }
  await assert.rejects(runBalance(race, { ...config, variants: ["control", "control"] }), TypeError);
  await assert.rejects(runBalance(race, { ...config, strategies: ["", "steady"] }), TypeError);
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

function factory(body: string) {
  return new URL(`data:text/javascript,${encodeURIComponent(`export function createMatch(job) {${body}}`)}`);
}

test("match methods retain their receiver and the report retains the original assignment", async () => {
  const fixture = factory(`
    const start = job.seed++;
    job.seats.reverse();
    return {
      limit: start + 1,
      game: {slots: 2, initial: () => start, accepts: () => true, step: n => n + 1},
      bots: [() => null, () => null],
      done(n) { return n === this.limit },
      outcome(n) { return {winner: 1, objective: this.done(n)} }
    };
  `);
  const report = await runBalance(fixture, { ...config, pairs: 1 });
  const row = report.results[0];
  assert.ok(row);
  assert.equal(row.meanTicks, 1);
  assert.equal(row.objectives, 2);
  assert.deepEqual(row.samples[0]?.assignment, { variant: "control", seed: 1, seats: config.strategies });
});

test("worker failures reach the caller even with a rejection listener and live timer", async () => {
  const fixture = factory(`
    process.on("unhandledRejection", () => {});
    setTimeout(() => {}, 1000);
    throw new Error("match refused");
  `);
  await assert.rejects(runBalance(fixture, config), /seed.*match refused/);
});

test("an async done callback cannot silently end matches at tick zero", async () => {
  const fixture = factory(`
    return {
      game: {slots: 2, initial: () => 0}, bots: [() => null, () => null],
      async done() { return false }, outcome: () => ({winner: 0, objective: true})
    };
  `);
  await assert.rejects(runBalance(fixture, { ...config, pairs: 1 }), /boolean.*done/);
});

test("an unrelated worker can import the public API without dispatch from worker data", async () => {
  const entry = new URL("../src/balance.ts", import.meta.url).href;
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(`import "${entry}";`)}`), {
    workerData: {
      simwrenBalance: entry,
      moduleUrl: "data:text/javascript,throw new Error('unexpected dispatch')",
    },
  });
  const code = await new Promise<number>((resolve, reject) => {
    worker.once("error", reject);
    worker.once("exit", resolve);
  });
  assert.equal(code, 0);
});

test("a state that JSON cannot store aborts the batch on any seed", async () => {
  const broken = (initial: string, step: string) =>
    factory(`
      return {
        game: {slots: 2, initial: () => ${initial}, step: s => ${step}},
        bots: [() => null, () => null],
        done: s => s.tick === 2, outcome: s => ({winner: s.x >= 0 ? 0 : 1, objective: true})
      };
    `);
  const start = "({x: 0, tick: 0})";
  // Seed 3 is not in the samples. The state is valid again at the end.
  const transient = broken(start, "({x: job.seed === 3 && s.tick === 0 ? 0 / 0 : 0, tick: s.tick + 1})");
  await assert.rejects(
    runBalance(transient, { ...config, pairs: 4 }),
    /"seed":3.*\$\.steps\[0\]\.expectedState\.x: expected a JSON value with finite numbers/,
  );
  await assert.rejects(
    runBalance(broken("({x: job.seed === 3 ? NaN : 0, tick: 0})", "({...s, tick: s.tick + 1})"), {
      ...config,
      pairs: 4,
    }),
    /"seed":3.*\$\.initialState\.x: expected/,
  );
  const report = await runBalance(transient, { ...config, pairs: 2 });
  assert.deepEqual(
    report.results[0]?.seats.map(seat => seat.wins),
    [4, 0],
  );
});

test("a bot or a step that edits the state in place aborts the batch", async () => {
  const fixture = factory(`
    return {
      game: {slots: 2, initial: () => ({hand: [3, 1, 2], tick: 0}), step: s => ({...s, tick: s.tick + 1})},
      bots: [() => null, s => { s.hand.sort(); return null }],
      done: s => s.tick === 1, outcome: () => ({winner: 0, objective: true})
    };
  `);
  await assert.rejects(
    runBalance(fixture, { ...config, pairs: 1 }),
    /"seed":1.*Tick 1: bot in slot 1 changed the existing state at \$\.hand\[0\]/,
  );
  const rules = factory(`
    return {
      game: {slots: 2, initial: () => ({tick: 0}), step: s => { s.tick++; return s }},
      bots: [() => null, () => null],
      done: s => s.tick === 1, outcome: () => ({winner: 0, objective: true})
    };
  `);
  await assert.rejects(
    runBalance(rules, { ...config, pairs: 1 }),
    /"seed":1.*Tick 1: step changed the existing state at \$\.tick/,
  );
});

test("a batch ends each match at done and accepts a command of any size", async () => {
  const fixture = factory(`
    const spots = [0, 10, 20, 30];
    return {
      game: {
        slots: 2, initial: () => ({lap: 0, at: 0}), accepts: text => text.length === 3000,
        step({lap}) {
          const at = spots[lap + 1];
          if (at === undefined) throw new Error("No spot after the finish");
          return {lap: lap + 1, at};
        }
      },
      bots: [() => "x".repeat(3000), () => null],
      done: s => s.lap === 3, outcome: () => ({winner: 0, objective: true})
    };
  `);
  const report = await runBalance(fixture, { ...config, variants: ["control"], pairs: 2 });
  assert.deepEqual([report.matches, report.results[0]?.meanTicks], [4, 3]);
});

test("a view that edits the state aborts the batch", async () => {
  const fixture = factory(`
    return {
      game: {
        slots: 2, initial: () => ({tick: 0, seen: 0}), step: s => ({...s, tick: s.tick + 1}),
        view(s) { s.seen++; return s.tick }
      },
      bots: [() => null, () => null],
      done: s => s.tick === 1, outcome: () => ({winner: 0, objective: true})
    };
  `);
  await assert.rejects(
    runBalance(fixture, { ...config, pairs: 1 }),
    /"seed":1.*Tick 1: view for slot 0 changed the existing state at \$\.seen/,
  );
});

test("worker progress messages cannot replace a balance report", async () => {
  const fixture = new URL(
    `data:text/javascript,${encodeURIComponent(`
    import { parentPort } from "node:worker_threads";
    parentPort.postMessage("ready");
    parentPort.postMessage({ rows: [] });
    export function createMatch() {
      return {
        game: {slots: 2, initial: () => 0}, bots: [() => null, () => null],
        done: () => true, outcome: () => ({winner: null, objective: true})
      };
    }
  `)}`,
  );
  const report = await runBalance(fixture, { ...config, pairs: 1 });
  assert.equal(report.results[0]?.draws, 2);
});
