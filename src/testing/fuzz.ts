import { acceptsCommand, type Game, type PrivateGame, playerView } from "../game.ts";
import { oversize } from "../limits.ts";
import { createRandom } from "../random.ts";
import { movableClock } from "./clock.ts";
import { firstDifference, sampledTicks } from "./replay.ts";
import { type BotMatch, doneAtStart, findMutation, restTicks, skipsSnapshot, viewDefect } from "./runner.ts";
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

/** How often the rules took or refused the commands that share a label. */
export interface CommandCount {
  accepted: number;
  refused: number;
}

export type FuzzResult<State, Input> = { gameId: string; seed: number } & (
  | {
      ok: true;
      runs: number;
      ticks: number;
      finished: number;
      /**
       * Counts for all commands sent, only if the project has a `commands` setting. A label is the text of a string
       * command (at most 64 characters), the sorted keys of an object joined with commas, or a JSON type name.
       */
      commands?: Record<string, CommandCount>;
      /** Set if the commands had more than 50 labels. The counts then leave out the later labels. */
      commandsTruncated?: true;
    }
  | ({
      ok: false;
      /** One-based run that failed. */
      run: number;
      /** Failing tick before the search for a shorter match. */
      foundAt: number;
      /**
       * Completed steps of the failing match. An invariant, view or done failure includes the step that caused it.
       * If a repeat after the end of the match failed, the trace holds the whole match.
       * Null if there is no valid initial state.
       */
      trace: Trace<State, Input> | null;
    } & Failure)
);

const maxShrinkMatches = 400;
const maxPool = 64;
const maxListed = 1000;
const maxLabels = 50;
const oddValues = [0, 1, -1, 0.5, 2 ** 31, 2 ** 53, 1e308, "", "__proto__", true, null, [], {}] as const;

/** @internal Rules can throw any value, even one that has no text. */
export function message(error: unknown) {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return "a value without text";
  }
}

/** Name the kind of a decoded command, so a report can count each action. */
function labelOf(command: unknown) {
  if (typeof command === "string") return command.slice(0, 64);
  if (Array.isArray(command)) return "array";
  return command !== null && typeof command === "object"
    ? Object.keys(command).sort().join(",")
    : typeof command;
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
  // The room changes -0 to 0 and ignores a command with a number too large for JSON, so rules never receive these.
  return JSON.parse(JSON.stringify(root.command)) as unknown;
}

/** @internal Run disturbed bot matches against the same callbacks that a live room uses. */
export function fuzzGame<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  match: Omit<BotMatch<State, Input, State | View>, "onStep"> & {
    commands?: (view: State | View, slot: number) => readonly Input[];
  },
  identity: { gameId: string; rulesRevision: string },
  options: FuzzOptions = {},
): FuzzResult<State, Input> {
  const { seed = 1, runs = 100 } = options;
  const { bots, maxTicks, commands } = match;
  if (!Number.isInteger(runs) || runs < 1 || runs > 100_000)
    throw new RangeError("Use a whole number of runs from 1 to 100000.");
  if (!Number.isSafeInteger(maxTicks) || maxTicks < 0)
    throw new RangeError("Use a non-negative integer tick budget.");
  if (bots.length !== game.slots) throw new RangeError(`Provide one bot for each of ${game.slots} slots.`);
  const seeds = createRandom(seed);
  // Only a success reports these counts. It has no shrink runs, so the counts cover the main runs alone.
  const counts = new Map<string, CommandCount>();
  let truncated = false;
  function countOf(command: unknown) {
    const label = labelOf(command);
    const known = counts.get(label);
    if (known) return known;
    if (counts.size === maxLabels) {
      truncated = true;
      return undefined;
    }
    const count = { accepted: 0, refused: 0 };
    counts.set(label, count);
    return count;
  }
  // JSON text of the initial state. Each match gets a fresh copy, so rules that edit data shared by
  // initial cannot change the start of a later match.
  let opening: string | undefined;
  let openingState: unknown;
  /** Whether a value is still the JSON data that the rules returned. An earlier match can break a shared one. */
  function intact(value: unknown, text: string) {
    try {
      validateJson(value, "$");
      return JSON.stringify(value) === text;
    } catch {
      return false;
    }
  }

  /**
   * Propose a raw command. `view` returns a fresh copy of what the player receives. `list` reads the project's
   * `commands` and reports a defect in them.
   */
  type Choose = (
    slot: number,
    tick: number,
    view: () => State | View,
    list: () => readonly unknown[],
  ) => unknown;
  let clock: ReturnType<typeof movableClock>;

  /**
   * Play until a failure, the end of the match or the tick limit. `choose` proposes raw commands. A refused command
   * becomes null, as in a live room, so a shorter candidate stays a legal match. `frames` holds the commands before
   * normalizeInput, so another play normalizes each one once. `states` and `inputs` hold JSON text
   * of what the rules returned and received, so a rule that later edits those objects cannot change the evidence.
   * With `rest`, play that many ticks after the end instead of up to the limit, because a live room keeps stepping.
   */
  function play(limit: number, choose: Choose, rest = 0) {
    let tick = 0;
    let end = limit;
    let frame: Frame | null = null;
    const frames: Frame[] = [];
    const states: string[] = [];
    const played: string[] = [];
    let failure: Failure | undefined;
    /** The tick at which `done` returned true. */
    let ended: number | undefined;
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

    function storable(value: unknown, source: string, label = "state") {
      try {
        validateJson(value, "$");
        return true;
      } catch (error) {
        const detail =
          error instanceof TraceValidationError
            ? ` at ${error.path}: ${error.reason}`
            : `: ${message(error)}`;
        fail("state", source, `The ${label} is not JSON${detail}`);
        return false;
      }
    }

    function listed(
      slot: number,
      state: State,
      before: string,
      view: () => State | View,
    ): readonly unknown[] {
      const list = guard("commands", state, before, () => {
        const all: unknown = commands?.(view(), slot);
        // Copy the items that fuzz can use, so a long list stays cheap.
        return Array.isArray(all) ? (all.slice(0, maxListed) as unknown[]) : undefined;
      });
      if (!list) return [];
      if (!list.value) {
        fail("state", "commands", "commands did not return an array");
        return [];
      }
      if (!storable(list.value, "commands", "command list")) return [];
      // Report a listed action even if no match ever sends it. Null means no command.
      for (const command of list.value) if (command !== null) countOf(command);
      return list.value;
    }

    /** JSON text alone hides an added function or undefined field, so also require plain JSON data. */
    function unchanged(value: unknown, before: string, source: string, label: string) {
      if (intact(value, before)) return true;
      fail("mutation", source, `${source} changed its ${label}`);
      return false;
    }

    if (opening === undefined) {
      try {
        const start = game.initial();
        if (storable(start, "initial")) opening = JSON.stringify(start);
        openingState = start;
      } catch (error) {
        fail("exception", "initial", `initial threw: ${message(error)}`);
      }
    }
    if (opening === undefined) return { failure, frames, states, played, ended };
    // The JSON text of the state. A state that validateJson accepts keeps its text when JSON decodes and encodes it.
    let before = opening;
    let state = JSON.parse(before) as State;
    // The object that the rules returned for this state, as a live room holds it. A later step must not write to it,
    // as a reused buffer does.
    let returned = intact(openingState, opening) ? { value: openingState, text: opening } : undefined;
    for (;;) {
      const current = state;
      states.push(before);
      // The invariant describes the match, so it does not have to hold after the end.
      if (ended === undefined) {
        const checked = guard("invariant", current, before, () => match.check?.(current, tick));
        if (!checked) break;
        if (checked.value !== undefined) {
          fail("assertion", "invariant", message(checked.value));
          break;
        }
      }
      if (skipsSnapshot(game, tick))
        guard("cadence.urgent", current, before, () => game.cadence?.urgent?.(current));
      // The room sends a view to every player before the first step and after each one, including the last.
      const views: unknown[] = [];
      for (let slot = 0; game.view && slot < game.slots && !failure; slot++) {
        const source = `view for slot ${slot}`;
        const reason = guard(source, current, before, () => {
          views[slot] = playerView(game, current, slot);
          return viewDefect(views[slot], slot);
        });
        if (reason?.value) fail("state", source, reason.value);
      }
      if (failure) break;
      if (ended === undefined) {
        const done = guard("done", current, before, () => match.done(current));
        if (!done) break;
        if (done.value) {
          if (tick === 0 && maxTicks > 0) {
            fail("assertion", "done", doneAtStart);
            break;
          }
          ended = tick;
          if (rest) end = tick + rest;
        }
      }
      if (tick === end) break;
      tick++;

      const inputs: (Input | null)[] = Array<Input | null>(game.slots).fill(null);
      const raws = Array<unknown>(game.slots).fill(null);
      frame = inputs;
      frames.push(raws);
      for (let slot = 0; slot < game.slots && !failure; slot++) {
        // A room sends the view in the field "state", and a toJSON receives that name.
        const view = () =>
          game.view
            ? (JSON.parse(JSON.stringify({ state: views[slot] })) as { state: View }).state
            : (JSON.parse(before) as State);
        const raw = choose(slot, tick, view, () => {
          const list = listed(slot, current, before, view);
          // The list describes the match, so it can fail after the end. No live room calls it.
          if (ended !== undefined && failure?.source === "commands" && failure.code !== "mutation")
            failure = undefined;
          return list;
        });
        if (raw === null || raw === undefined) continue;
        const text = JSON.stringify(raw);
        raws[slot] = JSON.parse(text);
        // The report keeps the command as sent until the rules accept it.
        inputs[slot] = JSON.parse(text) as Input;
        let command = JSON.parse(text) as unknown;
        const normalize = game.normalizeInput?.bind(game);
        const source = `accepts or legal for slot ${slot}`;
        let canonical = text;
        const accepted = guard(source, current, before, () => {
          if (normalize) {
            const ok = game.accepts(command);
            if (!unchanged(command, text, source, "input") || !ok) return false;
            command = normalize(command as Input);
            if (!storable(command, "normalizeInput", "normalized command")) return false;
            canonical = JSON.stringify(command);
          }
          const ok = acceptsCommand(game, current, slot, command);
          return unchanged(command, canonical, source, "input") && ok;
        });
        if (failure) break;
        if (commands) {
          const count = countOf(raws[slot]);
          if (count) count[accepted?.value ? "accepted" : "refused"]++;
        }
        const size = accepted?.value && oversize(text);
        if (size) {
          fail("state", `command from slot ${slot}`, `The command from slot ${slot} ${size}`);
          break;
        }
        if (accepted?.value) inputs[slot] = JSON.parse(canonical) as Input;
        else inputs[slot] = raws[slot] = null;
      }
      if (failure) break;
      const text = JSON.stringify(inputs);
      frame = JSON.parse(text) as Frame;
      const live = returned ?? { value: current, text: before };
      const kept = () => live.value === current || unchanged(live.value, live.text, "step", "earlier state");
      const next = guard("step", current, before, () => game.step(current, inputs));
      if (!next) break;
      if (!unchanged(inputs, text, "step", "inputs")) break;
      if (!kept()) break;
      if (!storable(next.value, "step")) break;
      // Rules can return data that they share between rounds or calls. A copy keeps a later edit out of it.
      const result = JSON.stringify(next.value);
      // A second call must agree. It gets the object that the rules returned and another clock. Counters, clocks,
      // Math.random and a state that JSON does not keep fail here.
      const held = live.value as State;
      const repeated = JSON.parse(text) as (Input | null)[];
      const again = guard("step", held, live.text, () => clock.later(() => game.step(held, repeated)));
      if (!again || !unchanged(repeated, text, "step", "inputs")) break;
      if (!kept() || !storable(again.value, "step")) break;
      // Equal text is the usual case and costs less than a full comparison. Key order alone is not a difference.
      const second = JSON.stringify(again.value);
      const difference = second === result ? undefined : firstDifference(JSON.parse(result), again.value);
      if (difference) {
        const retry = (from: State) => {
          try {
            return JSON.stringify(game.step(from, JSON.parse(text)));
          } catch {
            return undefined;
          }
        };
        // Only a state that holds one object in two places keeps both results apart.
        if (held !== current && retry(held) === second && retry(JSON.parse(before)) === result)
          fail(
            "state",
            "step",
            `step gave another result for the state that the rules returned than for its JSON copy at ${difference.path}. The state holds one object in two places`,
          );
        else
          fail(
            "repeatability",
            "step",
            `step gave two results for the same state and inputs at ${difference.path}`,
          );
        break;
      }
      returned = { value: again.value, text: second };
      before = result;
      state = JSON.parse(result) as State;
      played.push(text);
    }
    // Earlier ticks must still agree after later ones. A variable that holds the last command fails here.
    for (const index of failure ? [] : sampledTicks(played.length)) {
      const before = states[index] as string;
      const text = played[index] as string;
      const from = JSON.parse(before) as State;
      tick = index + 1;
      frame = JSON.parse(text) as Frame;
      const next = guard("step", from, before, () => game.step(from, JSON.parse(text)));
      if (!next || !storable(next.value, "step")) break;
      const expected = states[tick] as string;
      const difference =
        JSON.stringify(next.value) === expected
          ? undefined
          : firstDifference(JSON.parse(expected), next.value);
      if (!difference) continue;
      fail(
        "repeatability",
        "step",
        `step gave another result when it ran again after later ticks at ${difference.path}`,
      );
      break;
    }
    return { failure, frames, states, played, ended };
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
    const choose: Choose = (slot, tick, view, list) => {
      if (tick >= (idleFrom[slot] ?? Infinity)) return null;
      let command: unknown = null;
      try {
        // A scripted bot can fail once the match leaves its script. Only the rules are under test.
        command = bots[slot]?.(view(), tick) ?? null;
        validateJson(command, "$");
      } catch {
        command = null;
      }
      if (command !== null) {
        const text = JSON.stringify(command);
        if (!known.has(text) && pool.length < maxPool) {
          known.add(text);
          pool.push(JSON.parse(text));
        }
      }
      if (random.next() >= disturbance) return command;
      const kind = random.integer(4);
      if (kind === 0) return null;
      // Draw again only with the setting. Other projects keep the random sequence of earlier releases.
      if (commands && random.integer(3) === 0) {
        const options = list();
        if (options.length) return random.pick(options);
      }
      if (!pool.length) return null;
      const chosen = random.pick(pool);
      if (kind !== 1) return chosen;
      const altered = tamper(chosen, random);
      // A room drops a client that sends too much, so its rules never see the command.
      return oversize(JSON.stringify(altered)) ? null : altered;
    };
    return play(maxTicks, choose, maxTicks && restTicks);
  }

  type Played = ReturnType<typeof play>;
  const replayed = (frames: readonly Frame[]) =>
    play(frames.length, (slot, tick) => frames[tick - 1]?.[slot] ?? null);
  // One callback can report several defects. Messages often include amounts, so compare them without numbers.
  const defect = ({ code, source, reason }: Failure) =>
    JSON.stringify([code, source, reason.replace(/-?\d+(\.\d+)?(e[+-]?\d+)?/gi, "#")]);

  /** Drop whole frames in shrinking blocks, then single commands, while the same defect remains. */
  function shrink(found: Played, failure: Failure) {
    // Keep each result with its own failure. A defect that appears only once then keeps the original evidence.
    let best = { ...found, failure };
    let left = maxShrinkMatches;
    function attempt(candidate: Frame[]) {
      left--;
      const result = replayed(candidate);
      if (!result.failure || defect(result.failure) !== defect(failure)) return false;
      best = { ...result, failure: result.failure };
      return true;
    }
    for (
      let size = Math.ceil(found.frames.length / 2);
      size >= 1;
      size = size === 1 ? 0 : Math.ceil(size / 2)
    )
      for (let start = 0; start < best.frames.length && left > 0; )
        if (!attempt(best.frames.toSpliced(start, size))) start += size;
    for (let index = 0; index < best.frames.length && left > 0; index++)
      for (let slot = 0; slot < game.slots && left > 0; slot++) {
        const frame = best.frames[index];
        if (frame && frame[slot] !== null) attempt(best.frames.with(index, frame.with(slot, null)));
      }
    return best;
  }

  function search(): FuzzResult<State, Input> {
    let ticks = 0;
    let finished = 0;
    for (let run = 1; run <= runs; run++) {
      const result = disturbed(seeds.integer(4294967296));
      ticks += result.ended ?? result.played.length;
      if (result.ended !== undefined) finished++;
      if (!result.failure) continue;
      // Shorter matches replay recorded commands and never call `commands`, so they cannot repeat its defect.
      const { failure, states, played } =
        result.failure.source === "commands"
          ? { ...result, failure: result.failure }
          : shrink(result, result.failure);
      let trace: Trace<State, Input> | null = null;
      const [initial, ...expected] = states.map(text => JSON.parse(text) as State);
      if (initial !== undefined) {
        const recorder = createTraceRecorder<State, Input>(identity.gameId, identity.rulesRevision, initial);
        for (const [index, state] of expected.entries())
          recorder.record(JSON.parse(played[index] as string) as (Input | null)[], state);
        trace = recorder.snapshot();
      }
      return {
        ok: false,
        gameId: identity.gameId,
        seed,
        run,
        foundAt: result.failure.tick,
        trace,
        ...failure,
      };
    }
    return {
      ok: true,
      gameId: identity.gameId,
      seed,
      runs,
      ticks,
      finished,
      // A command can be the text "__proto__". fromEntries keeps it as an ordinary key.
      ...(commands ? { commands: Object.fromEntries(counts) } : {}),
      ...(truncated ? { commandsTruncated: true as const } : {}),
    };
  }
  clock = movableClock();
  try {
    return search();
  } finally {
    clock.restore();
  }
}
