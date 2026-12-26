// Slots have stable indices. A null input means no new command this tick.
export interface Rules<State, Input> {
  readonly slots: number;
  readonly tickMs: number;
  /** Opt in to fixed deadlines and periodic snapshots. Roster changes always publish. */
  readonly cadence?: { every: number; maxCatchUp?: number; urgent?: (state: State) => boolean };
  /** Live rooms only. Wait for every slot before accepting commands or advancing. Defaults to false. */
  readonly requireFullRoom?: boolean;
  /** Live rooms only. Keep the first or last valid command per slot per tick. Defaults to last. */
  readonly inputPolicy?: "first" | "last";
  /** Live alternative to first/last. Reduce ordered legal commands to one legal replay input. */
  readonly batch?: { limit: number; select(inputs: readonly Input[]): Input | null };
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
  /**
   * Sequence of this connection's latest command that the room handled: applied, replaced or rejected. 0 before the
   * first. A single-room host that sends it must also send a snapshot at least every 30 seconds.
   */
  ack?: number;
  /** Present only on single-room hosts with chat. Changes on each join or leave. */
  chatRevision?: number;
  /**
   * One display name per slot, or null. Present only in private rooms where a player gave a name.
   * This is text from other players, so draw it only as text.
   */
  names?: readonly (string | null)[];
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
        if (!withinRadius(view, from, radius)) continue;
      }
    }
    result.push(view);
  }
  return result;
}

// Most comparisons are far enough apart that rounding cannot change the result.
function withinRadius(point: InterestPoint, from: InterestPoint, radius: number) {
  const dx = point.x - from.x;
  const dy = point.y - from.y;
  const dz = (point.z ?? 0) - (from.z ?? 0);
  if (radius === 0) return dx === 0 && dy === 0 && dz === 0;
  const squared = dx * dx + dy * dy + dz * dz;
  const limit = radius * radius;
  const scale = Math.max(squared, limit);
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return false;
  // Allow for subtraction, squaring and two additions before trusting the sign.
  if (scale >= 2 ** -1022 && Math.abs(squared - limit) > 16 * Number.EPSILON * scale) {
    return squared < limit;
  }

  // Near ties, overflow and underflow need exact arithmetic. Every finite binary64
  // value is an integer multiple of 2^-1074. Subtract only after conversion.
  const bits = new DataView(new ArrayBuffer(8));
  function units(value: number) {
    bits.setFloat64(0, Math.abs(value));
    const exponent = bits.getUint16(0) >> 4;
    const fraction = bits.getBigUint64(0) & ((1n << 52n) - 1n);
    const magnitude = exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
    return value < 0 ? -magnitude : magnitude;
  }
  const x = units(point.x) - units(from.x);
  const y = units(point.y) - units(from.y);
  const z = units(point.z ?? 0) - units(from.z ?? 0);
  const r = units(radius);
  return x * x + y * y + z * z <= r * r;
}
