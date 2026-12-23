import { acceptsCommand, type Game, type PrivateGame, playerView } from "../game.ts";
import { firstDifference } from "./replay.ts";
import { TraceValidationError, validateJson } from "./trace.ts";

export interface BotMatch<State, Input, View> {
  /** One bot per slot. Tick 1 chooses the first frame. Null means no new command. */
  bots: readonly ((view: View, tick: number) => Input | null)[];
  /** Maximum number of steps. Zero only checks the initial state. */
  maxTicks: number;
  done: (state: State) => boolean;
  /** Return a failure reason or undefined. Runs at tick 0 and after every step, before done. */
  check?: (state: State, tick: number) => string | undefined;
  /** Receives the actual step arguments and result by reference. Callbacks must not mutate them. */
  onStep?: (inputs: readonly (Input | null)[], state: State) => void;
}

/** path is relative to the changed target. */
interface Mutation {
  ok: false;
  code: "mutation";
  tick: number;
  reason: string;
  target: "state" | "inputs";
  path: string;
}

export type RunResult<State> = { state: State; ticks: number } & (
  | { ok: true }
  | { ok: false; code: "config" | "input" | "assertion" | "budget"; tick: number; reason: string }
);

/** Project playtests also detect edits to existing data. */
export type ProjectResult<State> = RunResult<State> | ({ state: State; ticks: number } & Mutation);

/** ticks counts completed steps. A rejected frame fails at the next tick without advancing the game. */
export function runBots<State, Input>(
  game: Game<State, Input>,
  match: BotMatch<State, Input, State>,
): RunResult<State>;
export function runBots<State, Input, View>(
  game: PrivateGame<State, Input, View>,
  match: BotMatch<State, Input, NoInfer<View>>,
): RunResult<State>;
export function runBots<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  match: BotMatch<State, Input, State | View>,
): RunResult<State> {
  // Only a run that detects mutations can report one.
  return runFromState(game, match, game.initial()) as RunResult<State>;
}

/** @internal before is JSON text. Compare text first because most callbacks change nothing. */
export function findMutation(
  target: Mutation["target"],
  before: string,
  after: unknown,
  tick: number,
  source: string,
  root = "$",
): Mutation | undefined {
  try {
    if (JSON.stringify(after) === before) return;
  } catch {
    // The edit added a cycle or a BigInt. The comparison below finds its path.
  }
  // Different text without a different field means a new key order.
  const path = firstDifference(JSON.parse(before), after, root)?.path ?? root;
  const label = target === "state" ? "the existing state" : "its inputs";
  return { ok: false, code: "mutation", tick, reason: `${source} changed ${label} at ${path}`, target, path };
}

/**
 * @internal Share the exact initial state with a project recorder.
 * With detectMutations, compare the state and inputs around each callback. This needs JSON states.
 */
export function runFromState<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  match: BotMatch<State, Input, State | View>,
  initialState: State,
  detectMutations = false,
): ProjectResult<State> {
  const { maxTicks } = match;
  let state = initialState;
  let ticks = 0;
  if (!Number.isSafeInteger(maxTicks) || maxTicks < 0) {
    return {
      ok: false,
      state,
      ticks,
      tick: 0,
      code: "config",
      reason: "Use a non-negative integer tick budget",
    };
  }
  const bots = match.bots.length === game.slots ? Array.from(match.bots) : undefined;
  if (!bots || bots.length !== game.slots || bots.some(bot => typeof bot !== "function")) {
    return {
      ok: false,
      state,
      ticks,
      tick: 0,
      code: "config",
      reason: `Provide one bot for each of ${game.slots} slots`,
    };
  }

  for (;;) {
    const before = detectMutations ? JSON.stringify(state) : undefined;
    const changed = (tick: number, source: string) =>
      before === undefined ? undefined : findMutation("state", before, state, tick, source);

    const reason = match.check?.(state, ticks);
    let mutation = match.check && changed(ticks, "check");
    if (mutation) return { ...mutation, state, ticks };
    if (reason !== undefined) return { ok: false, state, ticks, tick: ticks, code: "assertion", reason };
    const complete = match.done(state);
    mutation = changed(ticks, "done");
    if (mutation) return { ...mutation, state, ticks };
    if (complete) return { ok: true, state, ticks };
    if (ticks === maxTicks) {
      return {
        ok: false,
        state,
        ticks,
        tick: ticks,
        code: "budget",
        reason: "Match did not finish within the tick budget",
      };
    }

    const tick = ticks + 1;
    const inputs: (Input | null)[] = [];
    const texts: string[] = [];
    const invalid: unknown[] = [];
    for (const [slot, bot] of bots.entries()) {
      const view = playerView(game, state, slot);
      mutation = game.view && changed(tick, `view for slot ${slot}`);
      if (mutation) return { ...mutation, state, ticks };
      let input = bot(view, tick);
      mutation = changed(tick, `bot in slot ${slot}`);
      if (mutation) return { ...mutation, state, ticks };
      if (detectMutations && input !== null) {
        try {
          validateJson(input, `$.steps[${ticks}].inputs[${slot}]`);
          // A live command is a separate decoded message. Bots must not share their objects with the rules.
          const text = JSON.stringify(input);
          texts[slot] = text;
          input = JSON.parse(text) as Input;
        } catch (error) {
          if (!(error instanceof TraceValidationError)) throw error;
          invalid.push(error);
        }
      }
      inputs.push(input);
    }
    for (let slot = 0; slot < inputs.length; slot++) {
      const input = inputs[slot] as Input | null;
      if (input === null) continue;
      const text = texts[slot];
      const accepted = acceptsCommand(game, state, slot, input);
      const source = `accepts or legal for slot ${slot}`;
      mutation =
        changed(tick, source) ??
        (text === undefined ? undefined : findMutation("inputs", text, input, tick, source, `$[${slot}]`));
      if (mutation) return { ...mutation, state, ticks };
      if (!accepted) {
        return {
          ok: false,
          state,
          ticks,
          tick,
          code: "input",
          reason: `Check the invalid command from bot in slot ${slot}`,
        };
      }
    }
    // Report a rejected command first. A trace cannot store an accepted one that is not JSON.
    if (invalid.length) throw invalid[0];
    const frame = detectMutations ? JSON.stringify(inputs) : undefined;
    const next = game.step(state, inputs);
    mutation =
      changed(tick, "step") ??
      (frame === undefined ? undefined : findMutation("inputs", frame, inputs, tick, "step"));
    if (mutation) return { ...mutation, state, ticks };
    state = next;
    ticks = tick;
    match.onStep?.(inputs, state);
  }
}
