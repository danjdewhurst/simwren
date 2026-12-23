import { acceptsCommand, type Game, type PrivateGame, playerView } from "../game.ts";
import { createRandom } from "../random.ts";
import { firstDifference } from "./replay.ts";
import { type BotMatch, findMutation } from "./runner.ts";
import { createTraceRecorder, type Trace, TraceValidationError, validateJson } from "./trace.ts";

export interface FuzzOptions {
  /** Unsigned 32-bit seed. The same rules, bots, seed and runs give the same report. Defaults to 1. */
  readonly seed?: number;
  /** Matches to play, from 1 to 100000. Defaults to 100. */
  readonly runs?: number;
}

type Frame = readonly unknown[];

interface Failure {
  code: "assertion" | "exception" | "mutation" | "repeatability" | "state";
  /** The callback at fault. A shorter match counts as the same defect only if this also matches. */
  source: string;
  tick: number;
  reason: string;
  /** The frame at fault, or null at tick 0. A command that broke `accepts` or `legal` appears in its slot. */
  inputs: Frame | null;
}

export type FuzzResult<State, Input> = { gameId: string; seed: number } & (
  | { ok: true; runs: number; ticks: number; finished: number }
  | ({
      ok: false;
      /** One-based run that failed. */
      run: number;
      /** Failing tick before the search for a shorter match. */
      foundAt: number;
      /** Completed steps before the failure. An assertion failure includes the step that caused it. */
      trace: Trace<State, Input>;
    } & Failure)
);

const maxShrinkMatches = 400;
const maxPool = 64;
const oddValues = [0, 1, -1, 0.5, 2 ** 31, 2 ** 53, 1e308, "", "__proto__", true, null, [], {}] as const;

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Change one value inside a decoded command, as a hand-written client could. */
function tamper(command: unknown, random: ReturnType<typeof createRandom>) {
  const root = { command: structuredClone(command) };
  const places: { owner: Record<string, unknown>; key: string }[] = [];
  function visit(owner: Record<string, unknown>, key: string) {
    places.push({ owner, key });
    const value = owner[key];
    if (value !== null && typeof value === "object")
      for (const child of Object.keys(value)) visit(value as Record<string, unknown>, child);
  }
  visit(root, "command");
  const { owner, key } = random.pick(places);
  const value = owner[key];
  if (typeof value === "number" && random.integer(2)) owner[key] = value + random.pick([-1, 1]);
  else if (owner !== root && !Array.isArray(owner) && random.integer(4) === 0) delete owner[key];
  else owner[key] = structuredClone(random.pick(oddValues));
  // The room decodes JSON, so rules never receive -0 or an infinite number.
  return JSON.parse(JSON.stringify(root.command)) as unknown;
}

/** @internal Run disturbed bot matches against the same callbacks that a live room uses. */
export function fuzzGame<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  match: Omit<BotMatch<State, Input, State | View>, "onStep">,
  identity: { gameId: string; rulesRevision: string },
  options: FuzzOptions = {},
): FuzzResult<State, Input> {
  const { seed = 1, runs = 100 } = options;
  const { bots, maxTicks } = match;
  if (!Number.isInteger(runs) || runs < 1 || runs > 100_000)
    throw new RangeError("Use a whole number of runs from 1 to 100000.");
  if (!Number.isSafeInteger(maxTicks) || maxTicks < 0)
    throw new RangeError("Use a non-negative integer tick budget.");
  if (bots.length !== game.slots) throw new RangeError(`Provide one bot for each of ${game.slots} slots.`);
  const seeds = createRandom(seed);

  /**
   * Play until a failure, the end of the match or the tick limit. `choose` proposes raw commands. A refused command
   * becomes null, as in a live room, so a shorter candidate stays a legal match.
   */
  function play(
    limit: number,
    choose: (slot: number, tick: number, state: State) => unknown,
    onStep?: (inputs: readonly (Input | null)[], state: State) => void,
  ) {
    let tick = 0;
    let frame: Frame | null = null;
    const frames: Frame[] = [];
    let failure: Failure | undefined;
    let finished = false;
    function fail(code: Failure["code"], source: string, reason: string) {
      failure ??= { code, source, tick, reason, inputs: structuredClone(frame) };
    }
    /** Report a throw or an edit to the existing state. Returns undefined after a failure. */
    function guard<T>(source: string, state: State, before: string, callback: () => T) {
      try {
        const value = callback();
        const edit = findMutation("state", before, state, tick, source);
        if (!edit) return { value };
        fail("mutation", source, edit.reason);
      } catch (error) {
        fail("exception", source, `${source} threw: ${message(error)}`);
      }
      return undefined;
    }

    function storable(state: State) {
      try {
        validateJson(state, "$");
        return true;
      } catch (error) {
        if (!(error instanceof TraceValidationError)) throw error;
        fail("state", "step", `The state is not JSON at ${error.path}: ${error.reason}`);
        return false;
      }
    }

    let state = game.initial();
    while (tick > 0 || storable(state)) {
      const current = state;
      const before = JSON.stringify(current);
      const checked = guard("invariant", current, before, () => match.check?.(current, tick));
      if (!checked) break;
      if (checked.value !== undefined) {
        fail("assertion", "invariant", checked.value);
        break;
      }
      const done = guard("done", current, before, () => match.done(current));
      if (!done) break;
      if (done.value) {
        finished = true;
        break;
      }
      if (tick === limit) break;
      tick++;

      const inputs: (Input | null)[] = Array<Input | null>(game.slots).fill(null);
      frame = inputs;
      for (let slot = 0; slot < game.slots && !failure; slot++) {
        // The room projects a view for each player on every tick.
        if (!guard(`view for slot ${slot}`, current, before, () => playerView(game, current, slot))) break;
        const raw = choose(slot, tick, current);
        if (raw === null || raw === undefined) continue;
        const text = JSON.stringify(raw);
        let command = JSON.parse(text) as unknown;
        const normalize = game.normalizeInput?.bind(game);
        const source = `accepts or legal for slot ${slot}`;
        inputs[slot] = command as Input;
        const accepted = guard(source, current, before, () => {
          if (normalize) {
            if (!game.accepts(command)) return false;
            command = normalize(command);
          }
          const canonical = JSON.stringify(command);
          const ok = acceptsCommand(game, current, slot, command);
          if (JSON.stringify(command) !== canonical) fail("mutation", source, `${source} changed its input`);
          return ok;
        });
        if (failure) break;
        inputs[slot] = accepted?.value ? (command as Input) : null;
      }
      if (failure) break;
      const text = JSON.stringify(inputs);
      frame = JSON.parse(text) as Frame;
      const next = guard("step", current, before, () => game.step(current, inputs));
      if (!next) break;
      if (JSON.stringify(inputs) !== text) {
        fail("mutation", "step", "step changed its inputs");
        break;
      }
      // A second call must agree. Hidden counters, clocks and Math.random fail here.
      const again = guard("step", current, before, () => game.step(current, JSON.parse(text)));
      if (!again) break;
      if (!storable(next.value)) break;
      const difference = firstDifference(next.value, again.value);
      if (difference) {
        fail(
          "repeatability",
          "step",
          `step gave two results for the same state and inputs at ${difference.path}`,
        );
        break;
      }
      state = next.value;
      frames.push(frame);
      onStep?.(inputs, state);
    }
    if (failure && failure.tick > frames.length && failure.inputs) frames.push(failure.inputs);
    return { failure, frames, ticks: tick, finished };
  }

  function disturbed(run: number) {
    const random = createRandom(run);
    // Mix quiet runs with hostile ones so some matches still reach their late rules.
    const disturbance = random.pick([0.05, 0.25, 0.6, 0.95]);
    // Some players leave the keyboard for the rest of the match, usually early. Losing paths need this.
    const idleFrom = bots.map(() =>
      random.integer(3) === 0 ? 1 + Math.floor(maxTicks * random.next() ** 4) : Infinity,
    );
    const pool: unknown[] = [];
    const known = new Set<string>();
    return play(maxTicks, (slot, tick, state) => {
      if (tick >= (idleFrom[slot] ?? Infinity)) return null;
      let command: unknown = null;
      try {
        // A scripted bot can fail once the match leaves its script. Only the rules are under test.
        command = bots[slot]?.(structuredClone(playerView(game, state, slot)), tick) ?? null;
        validateJson(command, "$");
      } catch {
        command = null;
      }
      if (command !== null) {
        const text = JSON.stringify(command);
        if (!known.has(text) && pool.length < maxPool) {
          known.add(text);
          pool.push(command);
        }
      }
      if (random.next() >= disturbance) return command;
      const kind = random.integer(4);
      if (kind === 0 || !pool.length) return null;
      const chosen = random.pick(pool);
      return kind === 1 ? tamper(chosen, random) : chosen;
    });
  }

  const replayed = (frames: readonly Frame[], onStep?: Parameters<typeof play>[2]) =>
    play(frames.length, (slot, tick) => frames[tick - 1]?.[slot] ?? null, onStep);

  /** Drop whole frames in shrinking blocks, then single commands, while the same defect remains. */
  function shrink(frames: Frame[], failure: Failure) {
    let best = { frames, failure };
    let matches = 0;
    function attempt(candidate: Frame[]) {
      if (matches >= maxShrinkMatches) return false;
      matches++;
      const result = replayed(candidate);
      if (result.failure?.code !== failure.code || result.failure.source !== failure.source) return false;
      best = { frames: result.frames, failure: result.failure };
      return true;
    }
    for (let size = Math.ceil(frames.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2))
      for (let start = 0; start < best.frames.length; )
        if (!attempt(best.frames.toSpliced(start, size))) start += size;
    for (let index = 0; index < best.frames.length; index++)
      for (let slot = 0; slot < game.slots; slot++) {
        const frame = best.frames[index];
        if (frame && frame[slot] !== null) attempt(best.frames.with(index, frame.with(slot, null)));
      }
    return best;
  }

  let ticks = 0;
  let finished = 0;
  for (let run = 1; run <= runs; run++) {
    const result = disturbed(seeds.integer(4294967296));
    ticks += result.frames.length;
    if (result.finished) finished++;
    if (!result.failure) continue;
    const { frames, failure } = shrink(result.frames, result.failure);
    const recorder = createTraceRecorder<State, Input>(
      identity.gameId,
      identity.rulesRevision,
      game.initial(),
    );
    replayed(frames, recorder.record);
    return {
      ok: false,
      gameId: identity.gameId,
      seed,
      run,
      foundAt: result.failure.tick,
      trace: recorder.snapshot(),
      ...failure,
    };
  }
  return { ok: true, gameId: identity.gameId, seed, runs, ticks, finished };
}
