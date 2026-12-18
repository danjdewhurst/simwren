import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fixtures, replay } from "../examples/fair-play/replay.ts";
import { createFairPlay } from "../src/fair-play.ts";

const sample = { tick: 0, validCommands: 2, invalidCommands: 0, distance: 1, acted: true };
const limits = { maxCommandsPerTick: 2, maxDistancePerTick: 1, minActionTicks: 3 };

test("revision 1 replays classify legal cases, faults and invalid commands", () => {
  const result = JSON.parse(
    execFileSync(process.execPath, ["examples/fair-play/run.ts"], { encoding: "utf8" }),
  );
  assert.equal(result.revision, 1);
  assert.deepEqual(result.falsePositives, ["latency"]);
  assert.equal(result.legalCases, 4);
  assert.deepEqual(result.withAllowance, []);
  assert.deepEqual(
    result.cases,
    Object.entries(fixtures).map(([name, frames]) => ({
      name,
      ...replay(JSON.parse(JSON.stringify(frames))),
    })),
  );
  assert.deepEqual(
    result.cases.map((c: { evidence: unknown[] }) => c.evidence),
    [
      [],
      [{ tick: 2, decision: "review", rule: "command-rate", observed: 4, limit: 3 }],
      [],
      [],
      [{ tick: 1, decision: "review", rule: "movement", observed: 13, limit: 1 }],
      [{ tick: 2, decision: "review", rule: "action-timing", observed: 1, limit: 3 }],
      [{ tick: 2, decision: "invalid", rule: "command", observed: 2, limit: 0 }],
    ],
  );
});

test("thresholds are inclusive and exemptions never conceal invalid input or erase action history", () => {
  const m = createFairPlay(limits);
  m.observe(sample);
  m.observe({ ...sample, tick: 3 });
  m.observe({
    ...sample,
    tick: 4,
    distance: 20,
    validCommands: 4,
    invalidCommands: 1,
    exempt: { movement: true, actionTiming: true, commandRate: true },
  });
  m.observe({ ...sample, tick: 6 });
  assert.deepEqual(m.snapshot().evidence, [
    { tick: 4, rule: "command", decision: "invalid", observed: 1, limit: 0 },
    { tick: 6, rule: "action-timing", decision: "review", observed: 2, limit: 3 },
  ]);
});

test("bounded private records wrap in order and snapshots cannot modify them", () => {
  const m = createFairPlay({ ...limits, capacity: 3 });
  const other = createFairPlay({});
  const event = { ...sample, validCommands: 4, distance: 10, secret: "private" };
  for (let tick = 0; tick < 5; tick++) m.observe({ ...event, tick });
  other.observe(event);
  assert.deepEqual(other.snapshot(), { dropped: 0, evidence: [] });
  const copy = m.snapshot();
  assert.equal(copy.dropped, 11);
  assert.deepEqual(
    copy.evidence.map(e => e.rule),
    ["command-rate", "movement", "action-timing"],
  );
  assert(!JSON.stringify(copy).includes("private"));
  for (const record of copy.evidence) record.tick = 9;
  assert.deepEqual(
    m.snapshot().evidence.map(e => e.tick),
    [4, 4, 4],
  );
});

test("invalid limits and samples fail before the monitor advances", () => {
  for (const options of [
    { capacity: 0 },
    { burstAllowance: 1 },
    { maxCommandsPerTick: 1, burstAllowance: -1 },
    { maxCommandsPerTick: Number.MAX_SAFE_INTEGER, burstAllowance: 1 },
    { capacity: 4097 },
    { maxDistancePerTick: Infinity },
    { maxCommandsPerTick: 0.5 },
    { minActionTicks: -1 },
  ])
    assert.throws(() => createFairPlay(options), RangeError);
  const m = createFairPlay(limits);
  for (const patch of [
    { tick: -1 },
    { validCommands: NaN },
    { invalidCommands: -1 },
    { distance: Infinity },
    { distance: -1 },
  ])
    assert.throws(() => m.observe({ ...sample, ...patch }), RangeError);
  m.observe(sample);
  assert.throws(() => m.observe(sample), RangeError);
  assert.deepEqual(m.snapshot().evidence, []);
});

test("only observed spare capacity offsets bursts and repeated excess still triggers review", () => {
  const m = createFairPlay({ maxCommandsPerTick: 3, burstAllowance: 1 });
  const send = (tick: number, validCommands: number, commandRate = false) =>
    m.observe({ ...sample, tick, validCommands, exempt: { commandRate } });
  send(0, 4);
  send(1, 0);
  send(2, 4);
  send(3, 4);
  send(4, 0);
  send(6, 4);
  send(7, 0);
  send(8, 0, true);
  send(9, 4);
  send(10, 0);
  send(11, 5);
  assert.deepEqual(
    m.snapshot().evidence.map(e => [e.tick, e.limit]),
    [
      [0, 3],
      [3, 3],
      [6, 3],
      [9, 3],
      [11, 4],
    ],
  );
  for (const [name, frames] of Object.entries(fixtures)) {
    if (name !== "latency") assert.deepEqual(replay(frames, 1), replay(frames));
  }
});

test("a portal only exempts its authorized destination", () => {
  assert.deepEqual(replay([{ arrivals: ["portal"], fault: 12 }]).evidence, [
    { tick: 1, decision: "review", rule: "movement", observed: 32, limit: 1 },
  ]);
});

test("an observation reads each host measurement once and a failed sample preserves credit", () => {
  const m = createFairPlay({ ...limits, burstAllowance: 1 });
  let reads = 0;
  m.observe({
    ...sample,
    validCommands: 1,
    get distance() {
      return ++reads === 1 ? 5 : NaN;
    },
  });
  assert.equal(reads, 1);
  const next = { ...sample, tick: 1, validCommands: 3 };
  assert.throws(() => m.observe({ ...next, acted: 1 as unknown as boolean }), TypeError);
  assert.throws(
    () =>
      m.observe({
        ...next,
        distance: 10,
        exempt: {
          get movement(): boolean {
            throw new Error("unavailable");
          },
        },
      }),
    /unavailable/,
  );
  m.observe(next);
  assert.deepEqual(m.snapshot().evidence, [
    { tick: 0, decision: "review", rule: "movement", observed: 5, limit: 1 },
    { tick: 1, decision: "review", rule: "action-timing", observed: 1, limit: 3 },
  ]);
});

test("credit accumulates across ticks and survives partial use", () => {
  const m = createFairPlay({ maxCommandsPerTick: 3, burstAllowance: 2 });
  for (const [tick, validCommands] of [2, 2, 4, 4, 4].entries())
    m.observe({ ...sample, tick, validCommands });
  assert.deepEqual(m.snapshot().evidence, [
    { tick: 4, rule: "command-rate", decision: "review", observed: 4, limit: 3 },
  ]);
});
