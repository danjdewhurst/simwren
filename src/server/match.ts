import { acceptsCommand, type Game, type PrivateGame, playerView, type Snapshot } from "../game.ts";

export interface RoomCapture<State, Input> {
  record(inputs: readonly (Input | null)[], state: State): void;
  finish(): void;
}

/** One simulation per roster. Transports choose when to start, pause or replace it. */
export function createMatch<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  startCapture?: (initialState: State) => RoomCapture<State, Input>,
) {
  const pending = Array<Input | null>(game.slots).fill(null);
  let state = game.initial();
  let tick = 0;
  let capture: RoomCapture<State, Input> | undefined;
  try {
    capture = startCapture?.(state);
  } catch {
    console.error("Could not start room capture. Check the initial state and capture settings.");
  }

  return {
    get tick() {
      return tick;
    },
    snapshot(slot: number, connected: boolean[]): Snapshot<State | View> {
      return { slot, connected, state: playerView(game, state, slot) };
    },
    queue(slot: number, input: unknown) {
      if (input === null || (game.inputPolicy === "first" && pending[slot] !== null)) return;
      if (game.normalizeInput) {
        if (!game.accepts(input)) return;
        input = game.normalizeInput(input);
      }
      if (acceptsCommand(game, state, slot, input)) pending[slot] = input;
    },
    clear() {
      pending.fill(null);
    },
    advance(observe?: (before: State, after: State, inputs: readonly (Input | null)[]) => void) {
      const inputs = pending.slice();
      const before = state;
      state = game.step(state, inputs);
      pending.fill(null);
      tick++;
      observe?.(before, state, inputs);
      try {
        capture?.record(inputs, state);
      } catch {
        capture = undefined;
        console.error("Discarded room capture. Check session limits and JSON compatibility.");
      }
    },
    finish() {
      try {
        capture?.finish();
      } catch {
        console.error(
          "Could not save room capture. Check directory permissions, file limits and free space.",
        );
      }
      capture = undefined;
    },
  };
}
