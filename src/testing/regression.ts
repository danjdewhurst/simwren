import type { Rules } from "../game.ts";
import { inspectTick, replayTrace } from "./replay.ts";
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

function summary(result: ReturnType<typeof replayTrace>) {
  return result.ok
    ? ({ ok: true, ticks: result.ticks } as const)
    : ({ ok: false, tick: result.tick, code: result.code } as const);
}

/** Only report is shareable. Keep the proposal, fixture and replay diagnostics private. */
export function reviewReplayFix<State, Input>(review: Review<State, Input>) {
  const { trace, expected, current, proposed, controls } = review;
  validateTrace(trace);
  if (!Array.isArray(expected) || expected.length !== trace.steps.length)
    throw new TraceValidationError("$.expected", "provide one expected state per frame");
  if (!current.revision.trim() || !proposed.revision.trim() || !proposed.patch.trim())
    throw new TraceValidationError("$.proposal", "provide both revisions and a patch");
  for (const control of controls) {
    validateTrace(control);
    if (control.gameId !== trace.gameId)
      throw new TraceValidationError("$.controls", "select traces for the same game");
  }
  const target: Trace<State, Input> = {
    ...trace,
    steps: trace.steps.map(({ inputs }, i) => ({ inputs, expectedState: expected[i] as State })),
  };
  validateTrace(target);
  function compare(sample: Trace<State, Input>) {
    const run = ({ rules, revision }: Revision<State, Input>) =>
      replayTrace(rules, structuredClone(sample), revision);
    return { before: run(current), after: run(proposed) };
  }
  const full = compare(target);
  const checks = controls.map(compare);
  const failure = full.before;
  // The preceding state already matched. Restore it to omit every unrelated frame.
  function isolate(tick: number) {
    const previous = inspectTick(target, Math.max(0, tick - 1));
    const fixture: Trace<State, Input> = structuredClone({
      version: 1,
      gameId: trace.gameId,
      rulesRevision: trace.rulesRevision,
      ...(tick > 0 ? { restored: true as const } : {}),
      initialState: previous.expectedState as State,
      steps: target.steps.slice(Math.max(0, tick - 1), tick),
    });
    return { tick, fixture, ...compare(fixture) };
  }
  const reproduction = failure.ok ? null : isolate(failure.tick);
  const verified =
    !failure.ok &&
    reproduction !== null &&
    !reproduction.before.ok &&
    reproduction.before.code === failure.code &&
    reproduction.after.ok &&
    full.after.ok &&
    checks.length > 0 &&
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
