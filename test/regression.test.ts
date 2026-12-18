import assert from "node:assert/strict";
import test from "node:test";
import { example } from "../examples/regression/run.ts";
import { reviewReplayFix, replayTrace, TraceValidationError } from "../src/testing/index.ts";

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
  fixture.steps[0].inputs[0] = 0;
  reproduction.fixture.initialState.score = 99;
  assert.deepEqual(example.trace, original);
  assert.equal(example.expected[0]?.score, 1);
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
