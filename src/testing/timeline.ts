import { firstDifference } from "./replay.ts";
import { fieldPath, type Trace, validateTrace } from "./trace.ts";

type Key = { readonly key: string; readonly array: boolean };

interface Change {
  /** State path in the format of replay, e.g. $.players[1].score. */
  path: string;
  before: unknown;
  after: unknown;
  /** An absent field uses null on this side, distinct from a recorded null. */
  missing?: "before" | "after";
}

interface TimelinePoint {
  tick: number;
  /** The frame that led to this tick. null at tick 0. */
  inputs: readonly unknown[] | null;
  /** null when the state has no such field. `missing` then marks the point. */
  value: unknown;
  missing?: true;
}

/** Trace validation covers enumerable fields only, so read no others. */
function has(value: object, key: string) {
  return Object.prototype.propertyIsEnumerable.call(value, key);
}

function isContainer(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/** @internal List the leaf fields that differ between two JSON values, up to a limit. */
export function changedFields(
  before: unknown,
  after: unknown,
  limit = 200,
  path = "$",
  out: Change[] = [],
): Change[] {
  if (out.length >= limit || Object.is(before, after)) return out;
  if (!isContainer(before) || !isContainer(after) || Array.isArray(before) !== Array.isArray(after)) {
    out.push({ path, before, after });
    return out;
  }
  const array = Array.isArray(after);
  const keys = array
    ? Object.keys(Array.isArray(before) && before.length >= after.length ? before : after)
    : [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  for (const key of keys) {
    if (out.length >= limit) break;
    const child = fieldPath(path, key, array);
    if (!has(before, key)) {
      out.push({ path: child, before: null, after: after[key], missing: "before" });
    } else if (!has(after, key)) {
      out.push({ path: child, before: before[key], after: null, missing: "after" });
    } else changedFields(before[key], after[key], limit, child, out);
  }
  return out;
}

/** Read a path that `fieldPath` wrote. */
function parsePath(path: string): Key[] {
  const invalid = () =>
    new RangeError(`Invalid path ${path}. Use the format of replay, such as $.players[0].score.`);
  if (typeof path !== "string" || !path.startsWith("$")) throw invalid();
  const keys: Key[] = [];
  const part = /\.([A-Za-z_$][\w$]*)|\[(0|[1-9]\d*)\]|\[("(?:[^"\\]|\\.)*")\]/y;
  part.lastIndex = 1;
  while (part.lastIndex < path.length) {
    const match = part.exec(path);
    if (!match) throw invalid();
    const [, name, index, quoted] = match;
    if (index !== undefined) keys.push({ key: index, array: true });
    else if (name !== undefined) keys.push({ key: name, array: false });
    else {
      try {
        keys.push({ key: JSON.parse(quoted ?? "") as string, array: false });
      } catch {
        throw invalid();
      }
    }
  }
  // One field has one spelling, so equal paths always compare as equal text.
  if (keys.reduce((parent, { key, array }) => fieldPath(parent, key, array), "$") !== path) throw invalid();
  return keys;
}

/** Return the value in a list, so an absent field differs from a recorded null. */
function readPath(state: unknown, keys: readonly Key[]): readonly [unknown] | undefined {
  let value = state;
  for (const { key, array } of keys) {
    if (!isContainer(value) || Array.isArray(value) !== array || !has(value, key)) return;
    value = value[key];
  }
  return [value];
}

/**
 * Find when one recorded value changed, without a game. Returns the value at `from`, then one
 * point for each later tick where the JSON value differs from the tick before. `path` uses the
 * format of replay, such as `$.players[0].score`, `$["odd key"]` or `$` for the whole state.
 *
 * `from` defaults to 0 and `to` to the last tick. Both are inclusive. `limit` caps the points
 * at 200 by default. Choose from 2 to 1000. `truncated: true` marks a longer timeline. Continue with
 * `from` set to the last tick returned.
 *
 * Throws TraceValidationError for an invalid trace. Throws RangeError for an invalid path, range
 * or limit and for a path that no state in the range has. Treat the returned values as read-only
 * references.
 *
 * @example
 * traceTimeline(trace, "$.lives").points.map(point => point.tick);
 */
export function traceTimeline(
  trace: unknown,
  path: string,
  options: { readonly from?: number; readonly to?: number; readonly limit?: number } = {},
): { path: string; from: number; to: number; points: TimelinePoint[]; truncated?: true } {
  validateTrace(trace);
  const last = trace.steps.length;
  const { from = 0, to = last, limit = 200 } = options;
  const keys = parsePath(path);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to > last || from > to) {
    throw new RangeError(`Cannot read ticks ${from} to ${to}. Choose a range within 0 to ${last}.`);
  }
  if (!Number.isSafeInteger(limit) || limit < 2 || limit > 1000) {
    throw new RangeError("Choose a limit from 2 to 1000 points.");
  }

  const points: TimelinePoint[] = [];
  let previous: readonly [unknown] | undefined;
  for (let tick = from; tick <= to; tick++) {
    const { inputs, state } = frameAt(trace, tick);
    const current = readPath(state, keys);
    if (tick > from) {
      const same = previous && current ? !firstDifference(previous, current) : previous === current;
      if (same) continue;
      if (points.length === limit) return { path, from, to, points, truncated: true };
    }
    points.push({ tick, inputs, ...(current ? { value: current[0] } : { value: null, missing: true }) });
    previous = current;
  }
  if (points.length === 1 && points[0]?.missing) {
    throw new RangeError(`No state from tick ${from} to ${to} has the path ${path}.`);
  }
  return { path, from, to, points };
}

function frameAt(trace: Trace, tick: number) {
  const step = tick ? trace.steps[tick - 1] : undefined;
  return step
    ? { inputs: step.inputs, state: step.expectedState }
    : { inputs: null, state: trace.initialState };
}
