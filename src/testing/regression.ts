import type { Rules } from "../game.ts";
import { type ReplayResult, replayFrames } from "./replay.ts";
import { type Trace, TraceValidationError, validateTrace } from "./trace.ts";

interface Revision<State, Input> {
  rules: Rules<State, Input>;
  revision: string;
}

interface Review<State, Input> {
  trace: Trace<State, Input>;
  /** Correct post-step states, one per frame. Tick zero comes from the trace. */
  expected: readonly State[];
  current: Revision<State, Input>;
  proposed: Revision<State, Input> & { patch: string };
  controls: readonly Trace<State, Input>[];
}

function summary(result: ReplayResult) {
  return result.ok
    ? ({ ok: true, ticks: result.ticks } as const)
    : ({ ok: false, tick: result.tick, code: result.code } as const);
}

function sameFailure(a: ReplayResult, b: ReplayResult) {
  if (a.ok || b.ok || a.code !== b.code) return false;
  if (a.code === "input" || b.code === "input")
    return a.code === "input" && b.code === "input" && a.slot === b.slot;
  return (
    a.path === b.path &&
    a.missing === b.missing &&
    JSON.stringify(a.actual) === JSON.stringify(b.actual) &&
    JSON.stringify(a.expected) === JSON.stringify(b.expected)
  );
}

/** Only report is shareable. Keep the proposal, fixture and replay diagnostics private. */
export function reviewReplayFix<State, Input>(review: Review<State, Input>) {
  const { trace, expected, current, proposed, controls } = review;
  validateTrace(trace);
  if (!Array.isArray(expected) || expected.length !== trace.steps.length)
    throw new TraceValidationError("$.expected", "provide one expected state per frame");
  if (!current.revision.trim() || !proposed.revision.trim() || !proposed.patch.trim())
    throw new TraceValidationError("$.proposal", "provide both revisions and a patch");
  function clean(sample: Trace<State, Input>, states?: readonly State[]): Trace<State, Input> {
    const steps = [];
    for (let i = 0; i < sample.steps.length; i++) {
      const step = sample.steps[i];
      if (!step) throw new TraceValidationError("$.steps", "missing step");
      steps.push({ inputs: step.inputs, expectedState: states ? (states[i] as State) : step.expectedState });
    }
    return {
      version: 1,
      gameId: sample.gameId,
      rulesRevision: sample.rulesRevision,
      ...(sample.restored ? { restored: true as const } : {}),
      initialState: sample.initialState,
      steps,
    };
  }
  if (!Array.isArray(review.controls))
    throw new TraceValidationError("$.controls", "provide an array of traces");
  const samples = [];
  for (let i = 0; i < controls.length; i++) {
    const control = controls[i];
    validateTrace(control);
    if (control.gameId !== trace.gameId)
      throw new TraceValidationError("$.controls", "select traces for the same game");
    samples.push(clean(control));
  }
  const target = clean(trace, expected);
  validateTrace(target);
  function compare(sample: Trace<State, Input>, observe?: (state: State) => void) {
    const before = replayFrames(current.rules, structuredClone(sample), current.revision, undefined, observe);
    const after = replayFrames(proposed.rules, structuredClone(sample), proposed.revision);
    return { before, after };
  }
  let previous = target.initialState;
  const full = compare(target, state => {
    // Defective rules can edit this state in place.
    previous = structuredClone(state);
  });
  const checks = samples.map(sample => compare(sample));
  const failure = full.before;
  // The preceding state already matched. Restore it to omit every unrelated frame.
  function isolate(tick: number) {
    const fixture: Trace<State, Input> = structuredClone({
      version: 1,
      gameId: trace.gameId,
      rulesRevision: trace.rulesRevision,
      ...(tick > 0 ? { restored: true as const } : {}),
      initialState: previous,
      steps: target.steps.slice(Math.max(0, tick - 1), tick),
    });
    return { tick, fixture, ...compare(fixture) };
  }
  const reproduction = failure.ok ? null : isolate(failure.tick);
  const verified =
    !failure.ok &&
    reproduction !== null &&
    !reproduction.before.ok &&
    sameFailure(reproduction.before, failure) &&
    reproduction.after.ok &&
    full.after.ok &&
    samples.some(sample => sample.steps.length > 0) &&
    checks.every(({ before, after }) => before.ok && after.ok);
  return {
    report: {
      verified,
      before: summary(failure),
      after: summary(full.after),
      fixture: reproduction && { before: summary(reproduction.before), after: summary(reproduction.after) },
      controls: checks.map(({ before, after }) => ({ before: summary(before), after: summary(after) })),
    },
    privateReview: {
      patch: proposed.patch,
      full,
      reproduction,
      controls: checks,
    },
  };
}
