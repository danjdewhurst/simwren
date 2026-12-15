import { acceptsCommand, type Game, type PrivateGame, playerView } from "../game.ts";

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

export type RunResult<State> = { state: State; ticks: number } & (
  | { ok: true }
  | { ok: false; code: "config" | "input" | "assertion" | "budget"; tick: number; reason: string }
);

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
  return runFromState(game, match, game.initial());
}

/** @internal Share the exact initial state with a project recorder. */
export function runFromState<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  match: BotMatch<State, Input, State | View>,
  initialState: State,
): RunResult<State> {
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
    const reason = match.check?.(state, ticks);
    if (reason !== undefined) return { ok: false, state, ticks, tick: ticks, code: "assertion", reason };
    if (match.done(state)) return { ok: true, state, ticks };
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
    const inputs = bots.map((bot, slot) => bot(playerView(game, state, slot), tick));
    const slot = inputs.findIndex(
      (input, index) => input !== null && !acceptsCommand(game, state, index, input),
    );
    if (slot !== -1) {
      return {
        ok: false,
        state,
        ticks,
        tick,
        code: "input",
        reason: `Check the invalid command from bot in slot ${slot}`,
      };
    }
    state = game.step(state, inputs);
    ticks = tick;
    match.onStep?.(inputs, state);
  }
}
