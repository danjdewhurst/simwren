import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { example } from "../examples/regression/run.ts";
import { replayTrace, reviewReplayFix, TraceValidationError } from "../src/testing/index.ts";

test("a temporary bonus defect becomes a standalone one-frame regression", () => {
  const original = structuredClone(example.trace);
  const { report, privateReview } = reviewReplayFix(example);
  const { reproduction, full } = privateReview;
  assert(reproduction);
  assert.deepEqual(full.before, {
    ok: false,
    code: "divergence",
    recordedRulesRevision: "v1",
    rulesRevision: "v1",
    tick: 2,
    inputs: [2],
    path: "$.score",
    expected: 3,
    actual: 2,
  });
  assert.equal(privateReview.patch, example.proposed.patch);
  const fixture = JSON.parse(JSON.stringify(reproduction.fixture));
  assert.equal(fixture.restored, true);
  assert.deepEqual(fixture.initialState, example.expected[0]);
  assert.deepEqual(fixture.steps, [{ inputs: [2], expectedState: example.expected[1] }]);
  assert.equal(replayTrace(example.current.rules, fixture, "v1").ok, false);
  assert.equal(replayTrace(example.proposed.rules, fixture, "v2").ok, true);
  assert.equal(report.verified, true);
  assert.deepEqual(report.after, { ok: true, ticks: 3 });
  assert.deepEqual(report.controls, [{ before: { ok: true, ticks: 2 }, after: { ok: true, ticks: 2 } }]);
  const first = reproduction.fixture.steps[0];
  assert(first);
  (first.inputs as number[])[0] = 0;
  reproduction.fixture.initialState.score = 99;
  assert.deepEqual(example.trace, original);
  assert.equal(example.expected[0]?.score, 1);
});

test("rules that edit the state in place still leave the preceding state in the fixture", () => {
  const { rules } = example.current;
  const step: typeof rules.step = (s, inputs) => Object.assign(s, rules.step(s, inputs));
  const current = { ...example.current, rules: { ...rules, step } };
  const { report, privateReview } = reviewReplayFix({ ...example, current });
  assert.deepEqual(privateReview.reproduction?.fixture.initialState, example.expected[0]);
  assert.deepEqual(report, reviewReplayFix(example).report);
});

test("a fix must pass later frames and independent controls on both versions", () => {
  const proposed = {
    ...example.proposed,
    rules: {
      ...example.proposed.rules,
      step: (s: typeof example.trace.initialState, inputs: readonly (number | null)[]) =>
        inputs[0] === 0 ? s : example.proposed.rules.step(s, inputs),
    },
  };
  const { report } = reviewReplayFix({ ...example, proposed });
  assert.equal(report.fixture?.after.ok, true);
  assert.deepEqual(report.after, { ok: false, tick: 3, code: "divergence" });
  assert.equal(report.verified, false);
  const checks = reviewReplayFix({
    ...example,
    proposed,
    trace: { ...example.trace, steps: example.trace.steps.slice(0, 2) },
    expected: example.expected.slice(0, 2),
    controls: [{ ...example.trace, steps: example.trace.steps.filter((_, i) => i !== 1) }],
  }).report;
  assert.equal(checks.after.ok, true);
  assert.equal(checks.controls[0]?.after.ok, false);
  assert.equal(checks.verified, false);
  assert.equal(reviewReplayFix({ ...example, controls: [] }).report.verified, false);
  assert.equal(reviewReplayFix({ ...example, current: example.proposed }).report.verified, false);
});

test("public report excludes private keys, values, inputs, revisions and patch", () => {
  const secret = "secret-marker";
  const rules = {
    slots: 1,
    tickMs: 1,
    initial: () => ({ [secret]: secret }),
    accepts: (v: unknown): v is string => v === secret,
    step: () => ({ [secret]: secret }),
  };
  const trace = {
    version: 1 as const,
    gameId: secret,
    rulesRevision: secret,
    initialState: rules.initial(),
    steps: [{ inputs: [secret], expectedState: rules.initial() }],
  };
  const { report } = reviewReplayFix({
    trace,
    expected: [{ [secret]: "changed" }],
    current: { rules, revision: secret },
    proposed: { rules, revision: secret, patch: secret },
    controls: [trace],
  });
  assert.equal(report.verified, false);
  assert.doesNotMatch(JSON.stringify(report), /secret|changed|inputs|path|patch/);
});

test("initial and rejected-input failures retain their replay semantics", () => {
  const current = {
    ...example.current,
    rules: { ...example.proposed.rules, initial: () => ({ ...example.trace.initialState, score: 5 }) },
  };
  const initial = reviewReplayFix({ ...example, current });
  assert.equal(initial.privateReview.reproduction?.fixture.steps.length, 0);
  assert.deepEqual(initial.report.before, { ok: false, tick: 0, code: "initial" });
  assert.equal(initial.report.verified, false);
  const rejected = reviewReplayFix({
    ...example,
    current: { ...current, rules: { ...example.proposed.rules, legal: (_s, _slot, v) => v !== 2 } },
  });
  assert.deepEqual(rejected.report.before, { ok: false, tick: 2, code: "input" });
  assert.equal(rejected.report.verified, true);
});

test("invalid traces, expected states and foreign controls fail before replay", () => {
  for (const review of [
    { ...example, trace: { ...example.trace, version: 2 as 1 } },
    { ...example, expected: [] },
    { ...example, expected: example.expected.map(s => ({ ...s, score: NaN })) },
    { ...example, controls: [{ ...example.trace, gameId: "other" }] },
  ])
    assert.throws(() => reviewReplayFix(review), TraceValidationError);
});

test("an empty restored control cannot verify a fix", () => {
  const empty = { ...example.trace, restored: true as const, steps: [] };
  assert.equal(reviewReplayFix({ ...example, controls: [empty] }).report.verified, false);
  assert.equal(reviewReplayFix({ ...example, controls: [empty, ...example.controls] }).report.verified, true);
});

test("review ignores metadata and reads all frames without array hooks", () => {
  const trace = structuredClone(example.trace);
  Object.defineProperty(trace.steps, "map", { value: () => [] });
  Object.defineProperty(trace, "extra", { enumerable: true, get: () => assert.fail() });
  const controls = structuredClone(example.controls);
  Object.defineProperty(controls, "map", { value: () => [] });
  const { report } = reviewReplayFix({ ...example, trace, controls });
  assert.equal(report.verified, true);
  assert.deepEqual(report.after, { ok: true, ticks: 3 });
});

test("a restored fixture preserves the actual key order before the failure", () => {
  const rules = {
    slots: 1,
    tickMs: 1,
    initial: () => ({ red: 0, blue: 0 }),
    accepts: (v: unknown): v is number => v === 1,
    step: (s: { red: number; blue: number }) => ({ ...s, [Object.keys(s)[0] as string]: 1 }),
  };
  const trace = {
    version: 1 as const,
    gameId: "teams",
    rulesRevision: "1",
    initialState: { blue: 0, red: 0 },
    steps: [{ inputs: [1], expectedState: { red: 1, blue: 0 } }],
  };
  const review = reviewReplayFix({
    trace,
    expected: [{ red: 1, blue: 1 }],
    current: { rules, revision: "1" },
    proposed: { rules: { ...rules, step: () => ({ red: 1, blue: 1 }) }, revision: "2", patch: "both" },
    controls: [],
  });
  const failure = review.privateReview.reproduction?.before;
  assert(failure && !failure.ok && failure.code === "divergence");
  assert.equal(failure.path, "$.blue");
});

test("the regression command prints the public report", () => {
  const json = execFileSync(process.execPath, ["examples/regression/run.ts"], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(json), reviewReplayFix(example).report);
});

test("a control list cannot hide a failure behind a forged length", () => {
  const controls = { 0: example.controls[0], 1: example.trace, length: 1 };
  assert.throws(
    () => reviewReplayFix({ ...example, controls: controls as unknown as typeof example.controls }),
    TraceValidationError,
  );
});

test("a different mismatch after restoration cannot verify the original defect", () => {
  const rules = {
    ...example.current.rules,
    step(s: typeof example.trace.initialState, inputs: readonly (number | null)[]) {
      const next = example.current.rules.step(s, inputs);
      if (inputs[0] === 2 && !Object.isFrozen(s)) return { ...next, score: 0 };
      return Object.freeze(next);
    },
  };
  const { report } = reviewReplayFix({ ...example, current: { ...example.current, rules } });
  assert.equal(report.after.ok, true);
  assert.equal(report.fixture?.after.ok, true);
  assert.equal(report.fixture?.before.ok, false);
  assert.equal(report.controls[0]?.before.ok, true);
  assert.equal(report.verified, false);
});
