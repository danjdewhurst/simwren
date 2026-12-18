// Slots have stable indices. A null input means no new command this tick.
export interface Rules<State, Input> {
  readonly slots: number;
  readonly tickMs: number;
  /** Live rooms only. Wait for every slot before accepting commands or advancing. Defaults to false. */
  readonly requireFullRoom?: boolean;
  /** Live rooms only. Keep the first or last valid command per slot per tick. Defaults to last. */
  readonly inputPolicy?: "first" | "last";
  initial(): State;
  /** A generic rules reference does not determine what a player can observe. */
  readonly view?: (state: State, slot: number) => unknown;
  accepts(value: unknown): value is Input;
  /** Optional canonical form for a validated network command, before queueing and capture. */
  normalizeInput?(input: Input): Input;
  /** Check a structurally valid command against the slot and current state. */
  legal?(state: State, slot: number, input: Input): boolean;
  step(state: State, inputs: readonly (Input | null)[]): State;
}

/** Public games expose the same state to every slot. */
export interface Game<State, Input> extends Rules<State, Input> {
  readonly view?: never;
}

/** A private game must project every snapshot and bot observation. */
export interface PrivateGame<State, Input, View> extends Rules<State, Input> {
  readonly view: (state: State, slot: number) => View;
}

export interface Snapshot<View> {
  slot: number;
  connected: boolean[];
  state: View;
  /** Steps in the current match. Hosts from this SDK version always send it. */
  tick?: number;
  /** Sequence of this connection's latest command that the room handled: applied, replaced or rejected. 0 before the first. */
  ack?: number;
}

/** Choose by presence of the projection. Even null is a valid private view. */
export function playerView<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  state: State,
  slot: number,
): State | View {
  return game.view ? game.view(state, slot) : state;
}

/** Validate commands against the pre-step state, never against another slot's pending input. */
export function acceptsCommand<State, Input>(
  game: Rules<State, Input>,
  state: State,
  slot: number,
  input: unknown,
): input is Input {
  return input !== null && game.accepts(input) && (!game.legal || game.legal(state, slot, input));
}

export function simulate<State, Input>(
  game: Rules<State, Input>,
  frames: Iterable<readonly (Input | null)[]>,
): State {
  let state = game.initial();
  for (const inputs of frames) {
    if (!Array.isArray(inputs) || inputs.length !== game.slots) throw new Error("Invalid input frame width");
    for (let slot = 0; slot < game.slots; slot++) {
      const input = inputs[slot];
      if (!Object.hasOwn(inputs, slot) || (input !== null && !acceptsCommand(game, state, slot, input))) {
        throw new Error(`Invalid input frame at slot ${slot}`);
      }
    }
    state = game.step(state, inputs);
  }
  return state;
}

interface InterestPoint {
  readonly x: number;
  readonly y: number;
  readonly z?: number;
}

/** Select from a slot's permitted entities. Explicit relevance bypasses spatial limits only. */
export interface PlayerInterest<View> {
  readonly region?: string | number;
  readonly distance?: { readonly from: InterestPoint; readonly radius: number };
  readonly relevant?: (entity: View) => boolean;
}

/** Project each entity to safe JSON or null before any relevance checks. Preserve source order. */
export function projectInterest<Entity, View extends InterestPoint & { readonly region?: string | number }>(
  entities: readonly Entity[],
  project: (entity: Entity) => View | null,
  interest: PlayerInterest<View>,
): View[] {
  const { region, distance, relevant } = interest;
  if (distance && (!Number.isFinite(distance.radius) || distance.radius < 0)) {
    throw new RangeError("Use a finite, non-negative interest radius.");
  }
  const result: View[] = [];
  for (const entity of entities) {
    const view = project(entity);
    if (view === null) continue;
    if (!relevant?.(view)) {
      if (region !== undefined && view.region !== region) continue;
      if (distance) {
        const { from, radius } = distance;
        const dx = view.x - from.x;
        const dy = view.y - from.y;
        const dz = (view.z ?? 0) - (from.z ?? 0);
        const squared = dx * dx + dy * dy + dz * dz;
        // Preserve exact integer boundaries. Use scaled distance if squares overflow or underflow.
        const inside =
          Number.isFinite(squared) && squared >= 2 ** -1022
            ? squared <= radius * radius
            : Math.hypot(dx, dy, dz) <= radius;
        if (!inside) continue;
      }
    }
    result.push(view);
  }
  return result;
}
