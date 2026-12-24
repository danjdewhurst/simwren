import { createRandom } from "../random.ts";
import { message } from "./fuzz.ts";
import { type Divergence, divergenceReason } from "./replay.ts";

export interface SweepOptions {
  /** First unsigned 32-bit seed. Defaults to 1. */
  readonly seed?: number;
  /** Consecutive seeds to play, from 1 to 10000. Defaults to 100. */
  readonly runs?: number;
}

interface Range {
  min: number;
  mean: number;
  max: number;
}

interface SweepFailure {
  seed: number;
  /** A playtest failure code, `repeatability` or `exception`. */
  code: string;
  /** Null for an `exception` before or after the match. */
  tick: number | null;
  reason: string;
  /** Only `input` names the slot and the first 200 characters of the refused command. */
  slot?: number;
  command?: string;
}

export interface SweepReport {
  ok: boolean;
  gameId: string;
  /** First seed. Match N of the sweep used `seed + N - 1`. */
  seed: number;
  runs: number;
  passed: number;
  /** Length of the passed matches, or null if none passed. */
  ticks: Range | null;
  /**
   * Fields of the project's `report` over the passed matches. A field that is always a number gives a range. Other
   * short values give a count for each value. Fields with other data or more than 20 values are absent.
   */
  report: Record<string, Range | Record<string, number>>;
  /** The first 20 failures in seed order. `runs - passed` is the total. */
  failures: SweepFailure[];
}

interface Match {
  result:
    | { ok: true }
    | { ok: false; code: string; tick: number; reason: string; slot?: number; command?: string };
  summary: { ok: boolean; ticks: number; divergence?: Divergence; report?: Record<string, unknown> };
}

const maxRuns = 10_000;
const maxFailures = 20;
const maxFields = 50;
const maxValues = 20;
const maxText = 64;

/** Keep running totals only, so memory does not grow with the number of matches. */
function summarize() {
  let count = 0;
  let sum = 0;
  let mean = 0;
  let min = Infinity;
  let max = -Infinity;
  let numeric = true;
  // Null once the field has a value that cannot be counted, or too many values.
  let counts: Map<string, number> | null = new Map();
  return {
    add(value: unknown) {
      if (typeof value === "number") {
        count++;
        sum += value;
        mean += value / count - mean / count;
        min = Math.min(min, value);
        max = Math.max(max, value);
      } else numeric = false;
      if (!counts) return;
      // An object can hold a toString field, so never convert it to text.
      const label = value !== null && typeof value === "object" ? null : String(value);
      const known = label === null ? undefined : counts.get(label);
      if (label === null || label.length > maxText || (known === undefined && counts.size === maxValues))
        counts = null;
      else counts.set(label, (known ?? 0) + 1);
    },
    // The sum gives an exact mean for ordinary values. The running mean covers a sum that overflows.
    range: (): Range | null =>
      numeric && count ? { min, mean: Number.isFinite(sum) ? sum / count : mean, max } : null,
    // A value can be the text "__proto__". fromEntries keeps it as an ordinary key.
    counts: () => counts && Object.fromEntries(counts),
  };
}

/** @internal Play one match for each seed and keep only the totals. */
export function sweepSeeds(
  gameId: string,
  play: (seed: number, onThrow: (match: { tick: number | null }) => void) => Match,
  options: SweepOptions = {},
): SweepReport {
  const { runs = 100 } = options;
  if (!Number.isInteger(runs) || runs < 1 || runs > maxRuns)
    throw new RangeError(`Use a whole number of runs from 1 to ${maxRuns}.`);
  const seed = createRandom(options.seed ?? 1).state;
  if (seed + runs - 1 > 0xffffffff)
    throw new RangeError("The last seed exceeds 4294967295. Use a lower seed or fewer runs.");

  const ticks = summarize();
  const fields = new Map<string, ReturnType<typeof summarize>>();
  const failures: SweepFailure[] = [];
  let passed = 0;
  /** Return the failure of one match. Its trace and state go out of scope here. */
  function run(current: number): SweepFailure | undefined {
    let match: Match;
    let thrownAt: number | null = null;
    try {
      match = play(current, ({ tick }) => {
        thrownAt = tick;
      });
    } catch (error) {
      return { seed: current, code: "exception", tick: thrownAt, reason: message(error) };
    }
    const { result, summary } = match;
    if (!result.ok) {
      const { code, tick, reason, slot, command } = result;
      return { seed: current, code, tick, reason, ...(code === "input" ? { slot, command } : {}) };
    }
    if (!summary.ok)
      return {
        seed: current,
        code: "repeatability",
        tick: summary.divergence?.tick ?? null,
        reason: divergenceReason(summary.divergence),
      };
    passed++;
    ticks.add(summary.ticks);
    for (const [name, value] of Object.entries(summary.report ?? {})) {
      let field = fields.get(name);
      if (!field) {
        if (fields.size === maxFields) continue;
        field = summarize();
        fields.set(name, field);
      }
      field.add(value);
    }
    return undefined;
  }
  for (let index = 0; index < runs; index++) {
    const failure = run(seed + index);
    if (failure && failures.length < maxFailures) failures.push(failure);
  }

  const report: [string, Range | Record<string, number>][] = [];
  for (const [name, field] of fields) {
    const summary = field.range() ?? field.counts();
    if (summary) report.push([name, summary]);
  }
  return {
    ok: passed === runs,
    gameId,
    seed,
    runs,
    passed,
    ticks: ticks.range(),
    report: Object.fromEntries(report),
    failures,
  };
}
