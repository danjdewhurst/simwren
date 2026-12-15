// Slots have stable indices. A null input means no new command this tick.
export interface Game<State, Input> {
  readonly slots: number;
  readonly tickMs: number;
  initial(): State;
  accepts(value: unknown): value is Input;
  /** Optional canonical form for a validated network command, before queueing and capture. */
  normalizeInput?(input: Input): Input;
  step(state: State, inputs: readonly (Input | null)[]): State;
}

export interface Snapshot<State> {
  slot: number;
  connected: boolean[];
  state: State;
}

export function simulate<State, Input>(
  game: Game<State, Input>,
  frames: Iterable<readonly (Input | null)[]>,
): State {
  let state = game.initial();
  for (const inputs of frames) {
    if (inputs.length !== game.slots || !inputs.every(i => i === null || game.accepts(i))) {
      throw new Error("Invalid input frame");
    }
    state = game.step(state, inputs);
  }
  return state;
}
