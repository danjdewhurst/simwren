import { randomUUID } from "node:crypto";
import { type Trace, TraceValidationError, validateJson } from "../testing/trace.ts";

/** Ten minutes of a game with a 20 ms tick. */
export const maxRecordedTicks = 30_000;
/** The memory of the recorded text. A debugger that opened a match keeps its ticks a little longer. */
export const maxRecordedBytes = 64 * 1024 * 1024;
/** Recording can take a tenth of the tick time on average. This allowance covers a short stall. */
const timeShare = 0.1;
const allowanceMs = 250;
/** The objects and pointers of one step. */
const stepOverhead = 100;

/** One step as JSON text, which takes much less memory than a tree of objects. */
interface Step {
  readonly inputs: string;
  readonly state: string;
}

/** A fixed copy of the recorded ticks. Later ticks of the match do not change it. */
export interface RecordedMatch {
  /** The same ticks of the same match give the same id. */
  readonly id: string;
  /** The match tick of the initial state. It is above 0 when the match was too long to hold from the start. */
  readonly startTick: number;
  /** The match tick at which the match went on after a reload. The ticks before it ran in another room. */
  readonly keptTick?: number;
  readonly initialState: string;
  readonly steps: readonly Step[];
  /** Why no later tick was recorded. */
  readonly stopped?: string;
}

/** Bytes that a string takes in memory. V8 stores ASCII text with one byte for each character. */
function size(text: string) {
  return Buffer.byteLength(text) === text.length ? text.length : text.length * 2;
}

/**
 * Record one live match for the replay debugger. It keeps the latest ticks within the limits and drops
 * the oldest. A hostile value can still throw, so the caller must contain errors.
 */
export function recordMatch(
  initialState: unknown,
  tickMs: number,
  {
    ticks = maxRecordedTicks,
    bytes = maxRecordedBytes,
    now = () => performance.now(),
    from = 0,
  }: { ticks?: number; bytes?: number; now?: () => number; from?: number } = {},
) {
  const id = randomUUID();
  const steps: Step[] = [];
  let startTick = from;
  let held = 0;
  let allowance = allowanceMs;
  let stopped: string | undefined;

  const tick = () => startTick + steps.length;
  /** Return undefined and stop when the value cannot be stored. */
  function store(value: unknown, name: string) {
    try {
      validateJson(value, "$");
      return JSON.stringify(value);
    } catch (error) {
      const where = error instanceof TraceValidationError ? ` at ${error.path}: ${error.reason}` : "";
      stopped = `The ${name} cannot be recorded${where}.`;
      return undefined;
    }
  }
  const stepSize = (step: Step) => size(step.inputs) + size(step.state) + stepOverhead;

  function spend(begun: number) {
    allowance -= now() - begun;
    if (allowance < 0)
      stopped = `Recording took too much of the tick time, so it stopped after match tick ${tick()} to keep the match at speed.`;
  }

  const created = now();
  let start = store(initialState, "initial state");
  if (start !== undefined) held = size(start);
  if (held > bytes) {
    start = undefined;
    stopped = "The initial state is too large to record.";
  }
  spend(created);

  return {
    /** Record the inputs and the state of the next tick. */
    record(inputs: unknown, state: unknown) {
      if (start === undefined || stopped) return;
      const begun = now();
      const next = tick() + 1;
      const frame = store(inputs, `input frame of match tick ${next}`);
      const after = frame === undefined ? undefined : store(state, `state of match tick ${next}`);
      if (frame === undefined || after === undefined) return;
      const step = { inputs: frame, state: after };
      const added = stepSize(step);
      if (added > bytes) {
        stopped = `The state of match tick ${next} is too large to record.`;
        return;
      }
      steps.push(step);
      held += added;
      while (steps.length > ticks || held > bytes) {
        const oldest = steps.shift();
        if (!oldest) break;
        // The state after the oldest step becomes the start of the recording.
        held -= size(start) + stepSize(oldest) - size(oldest.state);
        start = oldest.state;
        startTick++;
      }
      allowance = Math.min(allowanceMs, allowance + tickMs * timeShare);
      spend(begun);
    },
    /** Copy the recorded ticks, or return the reason when even the initial state is missing. */
    open(): RecordedMatch | { readonly stopped: string } {
      if (start === undefined) return { stopped: stopped ?? "" };
      return {
        id: `${id}-${tick()}`,
        startTick,
        ...(from ? { keptTick: from } : {}),
        initialState: start,
        steps: steps.slice(),
        ...(stopped === undefined ? {} : { stopped }),
      };
    },
  };
}

export type MatchRecorder = ReturnType<typeof recordMatch>;

/** Replaces a recorder that threw. */
export const failedRecorder: MatchRecorder = {
  record() {},
  open: () => ({ stopped: "The match holds a value that cannot be recorded." }),
};

/**
 * Build the trace of a recorded match. `restored` makes replay start from the recorded initial state, because
 * a live match can start from a state that `initial()` does not repeat, such as one with a random match id.
 */
export function recordedTrace(
  match: RecordedMatch,
  project: { readonly gameId: string; readonly rulesRevision: string },
): Trace {
  return {
    version: 1,
    gameId: project.gameId,
    rulesRevision: project.rulesRevision,
    restored: true,
    initialState: JSON.parse(match.initialState),
    steps: match.steps.map(step => ({
      inputs: JSON.parse(step.inputs),
      expectedState: JSON.parse(step.state),
    })),
  };
}
