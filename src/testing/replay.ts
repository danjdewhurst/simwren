import { acceptsCommand, type Rules } from "../game.ts";
import { type Trace, fieldPath, TraceValidationError, validateJson, validateTrace } from "./trace.ts";

function validateResult(state: unknown, tick: number) {
  try {
    validateJson(state, tick === 0 ? "$.actualInitialState" : `$.steps[${tick - 1}].actualState`);
  } catch (cause) {
    if (!(cause instanceof TraceValidationError)) throw cause;
    throw new TraceValidationError(cause.path, cause.reason, tick, { cause });
  }
}

interface Difference {
  /** State-relative path, e.g. $.players[1].score. */
  path: string;
  expected: unknown;
  actual: unknown;
  /** An absent property or array element uses null on this side, distinct from a recorded null. */
  missing?: "expected" | "actual";
}

export type ReplayResult = {
  recordedRulesRevision: string;
  rulesRevision: string;
  /** Present when the trace started from restored saved progress. Tick 0 then comes from the trace. */
  restored?: true;
} & (
  | { ok: true; ticks: number }
  | ({ ok: false; code: "initial"; tick: 0; inputs: null } & Difference)
  | ({ ok: false; code: "divergence"; tick: number; inputs: readonly unknown[] } & Difference)
  | {
      ok: false;
      code: "input";
      tick: number;
      inputs: readonly unknown[];
      slot: number | null;
      reason: string;
    }
);

/** Where a replay of a fresh recording first differed. `path` is absent if the rules refused a recorded command. */
export interface Divergence {
  tick: number;
  path?: string;
  /** The replay agreed, but this step gave another result when it ran again after later ticks. */
  repeated?: true;
}

/** @internal Read the first difference of a failed replay without its values, which can be private. */
export function divergenceOf(result: ReplayResult): Divergence | undefined {
  if (result.ok) return;
  return { tick: result.tick, ...("path" in result ? { path: result.path } : {}) };
}

/** @internal Older projects do not name the difference. */
export function divergenceReason(divergence?: Divergence) {
  if (!divergence) return "The game state changed on replay";
  const { tick, path, repeated } = divergence;
  if (repeated) return `Step ${tick} gave another value when it ran again after later ticks, at ${path}`;
  if (path === undefined) return `The replay refused a recorded command at tick ${tick}`;
  return tick === 0
    ? `initial() gave another state on replay, at ${path}`
    : `The replay gave another value at tick ${tick}, ${path}`;
}

const maxSamples = 8;

/** @internal Choose steps to run again out of order, from the last sample back to the first step. Zero-based. */
export function sampledTicks(steps: number) {
  const count = Math.min(steps, maxSamples);
  return Array.from({ length: count }, (_, index) => Math.floor(((count - 1 - index) * steps) / count));
}

/** @internal Run some recorded steps again out of order. A variable that holds the last command changes a result. */
export function repeatSteps<State, Input>(
  game: Rules<State, Input>,
  { initialState, steps }: Trace<State, Input>,
): Divergence | undefined {
  for (const index of sampledTicks(steps.length)) {
    const { inputs, expectedState } = steps[index] as Trace<State, Input>["steps"][number];
    // A recorded state can be null, so only the first step starts from the initial state.
    const before = index === 0 ? initialState : (steps[index - 1]?.expectedState as State);
    const state = game.step(structuredClone(before), structuredClone(inputs));
    const difference = sameJson(expectedState, state) ? undefined : firstDifference(expectedState, state);
    if (difference) return { tick: index + 1, path: difference.path, repeated: true };
  }
  return undefined;
}

function isContainer(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/**
 * @internal Compare two values that validateJson accepts, without paths or sorted keys.
 * It agrees with firstDifference on those values. Use firstDifference alone for other values.
 */
export function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!isContainer(left) || !isContainer(right)) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (!sameJson(left[index], right[index])) return false;
    }
    return true;
  }
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.prototype.propertyIsEnumerable.call(right, key)) return false;
    if (!sameJson(left[key], right[key])) return false;
  }
  return true;
}

/** @internal Visit array indices numerically and object keys lexically, regardless of insertion order. */
export function firstDifference(expected: unknown, actual: unknown, path = "$"): Difference | undefined {
  if (expected === actual) return;
  if (!isContainer(expected) || !isContainer(actual) || Array.isArray(expected) !== Array.isArray(actual)) {
    return { path, expected, actual };
  }

  const keys =
    Array.isArray(expected) && Array.isArray(actual)
      ? Object.keys(expected.length >= actual.length ? expected : actual)
      : [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  for (const key of keys) {
    const child = fieldPath(path, key, Array.isArray(expected));
    if (!Object.prototype.propertyIsEnumerable.call(expected, key)) {
      return { path: child, expected: null, actual: actual[key], missing: "expected" };
    }
    if (!Object.prototype.propertyIsEnumerable.call(actual, key)) {
      return { path: child, expected: expected[key], actual: null, missing: "actual" };
    }
    const difference = firstDifference(expected[key], actual[key], child);
    if (difference) return difference;
  }
}

/**
 * Select the game by gameId before replay. A revision change alone does not fail replay.
 * Check tick 0 before any steps, then stop at the first rejected frame or different state.
 * Within a state, compare object keys in lexical order and array indices in numeric order.
 * An input error identifies the zero-based slot, or null for a width error.
 * Invalid traces and non-JSON rule results throw TraceValidationError. Treat inputs and
 * returned values as read-only references. A trace with `restored: true` comes from a
 * match that restored saved progress. Replay then starts from its recorded initial state,
 * reports `restored: true` and does not compare tick 0 with game.initial(). To check
 * tick 0 too, pass the expected restored state as initialState.
 * An explicit null is a state. Only an omitted or undefined argument selects the default.
 *
 * @example
 * const result = replayTrace(game, trace, "r2");
 * if (!result.ok) inspectTick(trace, result.tick);
 */
export function replayTrace<State, Input>(
  game: Rules<State, Input>,
  trace: unknown,
  rulesRevision: string,
  initialState?: State,
): ReplayResult {
  return replayFrames(game, trace, rulesRevision, initialState);
}

/** @internal Observe the actual state immediately before each attempted frame. */
export function replayFrames<State, Input>(
  game: Rules<State, Input>,
  trace: unknown,
  rulesRevision: string,
  initialState?: State,
  beforeFrame?: (state: State) => void,
): ReplayResult {
  validateTrace(trace);
  const restored = trace.restored === true;
  const revisions = {
    recordedRulesRevision: trace.rulesRevision,
    rulesRevision,
    ...(restored ? { restored: true as const } : {}),
  };
  let state =
    initialState !== undefined
      ? initialState
      : restored
        ? (structuredClone(trace.initialState) as State)
        : game.initial();
  validateResult(state, 0);
  const initial = sameJson(trace.initialState, state)
    ? undefined
    : firstDifference(trace.initialState, state);
  if (initial) return { ok: false, code: "initial", tick: 0, inputs: null, ...revisions, ...initial };

  for (let index = 0; index < trace.steps.length; index++) {
    const step = trace.steps[index];
    if (!step) throw new TraceValidationError(`$.steps[${index}]`, "expected a step object");
    const { inputs, expectedState } = step;
    const tick = index + 1;
    beforeFrame?.(state);
    const result = advance(game, state, inputs, tick);
    if (!result.ok) return { ...result, ...revisions, inputs };
    state = result.state;
    const difference = sameJson(expectedState, state) ? undefined : firstDifference(expectedState, state);
    if (difference) return { ok: false, code: "divergence", ...revisions, tick, inputs, ...difference };
  }
  return { ok: true, ticks: trace.steps.length, ...revisions };
}

/**
 * Read recorded values by reference without invoking a game. Tick 0 has no frame.
 * Invalid traces throw TraceValidationError. Ticks outside 0..steps.length or
 * non-integers throw RangeError. Trace ticks continue across round resets.
 */
export function inspectTick(trace: unknown, tick: number) {
  validateTrace(trace);
  if (tick === 0) return { tick: 0, inputs: null, expectedState: trace.initialState };
  const step = tick > 0 && tick <= trace.steps.length ? trace.steps[tick - 1] : undefined;
  if (!Number.isSafeInteger(tick) || !step) {
    throw new RangeError(`Cannot inspect tick ${tick}. Choose an integer from 0 to ${trace.steps.length}.`);
  }
  return { tick, inputs: step.inputs, expectedState: step.expectedState };
}

function advance<State, Input>(
  game: Rules<State, Input>,
  state: State,
  inputs: readonly unknown[],
  tick: number,
) {
  if (inputs.length !== game.slots) {
    return {
      ok: false as const,
      code: "input" as const,
      tick,
      slot: null,
      reason: `Provide one command or null for each of ${game.slots} slots at tick ${tick}`,
    };
  }
  const frame: (Input | null)[] = [];
  for (let slot = 0; slot < inputs.length; slot++) {
    const command = inputs[slot];
    if (command !== null && !acceptsCommand(game, state, slot, command)) {
      return {
        ok: false as const,
        code: "input" as const,
        tick,
        slot,
        reason: `Check the command in slot ${slot} at tick ${tick} against the selected rules`,
      };
    }
    frame.push(command);
  }
  state = game.step(state, frame);
  validateResult(state, tick);

  return { ok: true as const, state };
}

/** @internal Evaluate assertions independently of recorded state equality. */
export function retestFrames<State, Input, End>(
  game: Rules<State, Input>,
  trace: Trace,
  check: ((state: State, tick: number) => string | undefined) | undefined,
  onEnd: (tick: number) => End,
  done?: (state: State) => boolean,
) {
  if ((!check && !done) || trace.restored)
    return {
      ok: false as const,
      code: "config" as const,
      reason: trace.restored
        ? "Cannot retest restored progress."
        : "The project has no check or invariant callback.",
    };
  let state = game.initial();
  validateResult(state, 0);
  for (let tick = 0; ; tick++) {
    const reason = check?.(state, tick);
    if (reason !== undefined) return { ok: false as const, code: "assertion" as const, tick, reason };
    if (done?.(state)) return { ok: true as const, ticks: tick };
    if (tick === trace.steps.length) return onEnd(tick);
    const step = trace.steps[tick];
    if (!step) throw new TraceValidationError(`$.steps[${tick}]`, "expected a step object");
    const result = advance(game, state, step.inputs, tick + 1);
    if (!result.ok) return result;
    state = result.state;
  }
}
