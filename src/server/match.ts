import {
  acceptsCommand,
  type Rules,
  type Game,
  type PrivateGame,
  playerView,
  type Snapshot,
} from "../game.ts";

/**
 * Decode text from a client, so the rules get only values that a trace or another JSON copy keeps. JSON.parse keeps
 * the sign of -0 and turns a large number such as 1e999 into Infinity. Throw on that number, as on invalid JSON.
 */
export function decode(text: string): unknown {
  const root = { value: JSON.parse(text) as unknown };
  clean(root);
  return root.value;
}

// A walk costs far less than a JSON.parse reviver.
function clean(parent: Record<string, unknown>) {
  for (const key of Object.keys(parent)) {
    const child = parent[key];
    if (child === 0) parent[key] = 0;
    else if (typeof child === "number" && !Number.isFinite(child)) throw new SyntaxError("Number too large.");
    else if (child !== null && typeof child === "object") clean(child as Record<string, unknown>);
  }
}

/** Encode the snapshots of one publication. Without a view every seat gets the same state, so encode it once. */
export function snapshotEncoder(game: Pick<Rules<never, unknown>, "view">) {
  let shared: string | undefined;
  return (snapshot: Snapshot<unknown>) => {
    if (game.view) return JSON.stringify(snapshot);
    shared ??= `"state":${JSON.stringify(snapshot.state)}`;
    // Keep the field order. A function also stops replace() from reading a $ in the state as a pattern.
    const text = shared;
    return JSON.stringify({ ...snapshot, state: 0 }).replace('"state":0', () => text);
  };
}

export interface RoomCapture<State, Input> {
  record(inputs: readonly (Input | null)[], state: State): void;
  finish(): void;
}

/** Check the settings that a match needs before its first state. */
export function checkBatch<Input>({
  batch,
  inputPolicy,
}: Pick<Rules<unknown, Input>, "batch" | "inputPolicy">) {
  if (
    batch &&
    (inputPolicy !== undefined || !Number.isInteger(batch.limit) || batch.limit < 1 || batch.limit > 64)
  )
    throw new RangeError("Use batch.limit from 1 to 64 without inputPolicy.");
}

/**
 * One simulation per roster. Transports choose when to start, pause or replace it.
 * With deferCapture, capture starts at the first step or at finish, so it records restored progress.
 * `start.restored` tells the capture that its initial state holds restored progress.
 */
export function createMatch<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  startCapture?: (initialState: State, start: { restored: boolean }) => RoomCapture<State, Input>,
  deferCapture = false,
  checkpoint?: { state: State; tick: number },
) {
  const pending = Array<Input | null>(game.slots).fill(null);
  const batch = game.batch;
  const batchLimit = batch?.limit;
  checkBatch(game);
  const queues = batch
    ? Array.from({ length: game.slots }, () => ({ attempts: 0, inputs: [] as Input[] }))
    : undefined;
  function clearPending(slot?: number) {
    if (slot === undefined) pending.fill(null);
    else pending[slot] = null;
    queues?.forEach((q, i) => {
      if (slot !== undefined && slot !== i) return;
      q.attempts = 0;
      q.inputs = [];
    });
  }
  let state = checkpoint ? checkpoint.state : game.initial();
  let tick = checkpoint?.tick ?? 0;
  let capture: RoomCapture<State, Input> | undefined;
  let started = false;
  let finished = false;
  let restored = !!checkpoint;
  function begin() {
    if (started) return;
    started = true;
    try {
      capture = startCapture?.(state, { restored });
    } catch {
      console.error("Could not start room capture. Check the initial state and capture settings.");
    }
    // The factory can end the match before it returns the capture.
    if (finished) save();
  }
  function save() {
    const ended = capture;
    capture = undefined;
    try {
      ended?.finish();
    } catch {
      console.error("Could not save room capture. Check directory permissions, file limits and free space.");
    }
  }
  if (!deferCapture) begin();

  return {
    batchLimit,
    get state() {
      return state;
    },
    get tick() {
      return tick;
    },
    snapshot(slot: number, connected: boolean[]): Snapshot<State | View> {
      return { slot, connected, state: playerView(game, state, slot) };
    },
    queue(slot: number, input: unknown) {
      const queue = queues?.[slot];
      if (batchLimit !== undefined && queue) {
        if (queue.attempts >= batchLimit) return;
        queue.attempts++;
      }
      if (input === null || (game.inputPolicy === "first" && pending[slot] !== null)) return;
      if (game.normalizeInput) {
        if (!game.accepts(input)) return;
        input = game.normalizeInput(input);
      }
      if (!acceptsCommand(game, state, slot, input)) return;
      if (queue) queue.inputs.push(input);
      else pending[slot] = input;
    },
    clear(slot?: number, resetSeat?: (state: State, slot: number) => State) {
      if (slot !== undefined && resetSeat) state = resetSeat(state, slot);
      clearPending(slot);
    },
    /** Replace the state before the first step only. Pending commands are cleared. */
    restore(update: (state: State) => State) {
      if (tick !== 0 || started) throw new Error("Restore progress before the first step and capture.");
      state = update(state);
      restored = true;
      clearPending();
    },
    /** Start a deferred capture now. Its factory can close the room, so check the room before prepare(). */
    begin,
    /**
     * Prepare without changing the visible tick until persistent storage commits.
     * Return undefined when the match ended, for example inside the capture factory.
     */
    prepare() {
      begin();
      if (finished) return;
      const inputs =
        queues && batch
          ? queues.map(({ inputs }, slot) => {
              if (!inputs.length) return null;
              const selected = batch.select(inputs);
              if (selected === null || !game.accepts(selected)) return null;
              const input =
                game.normalizeInput && !inputs.some(x => Object.is(x, selected))
                  ? game.normalizeInput(selected)
                  : selected;
              return acceptsCommand(game, state, slot, input) ? input : null;
            })
          : pending.slice();
      const next = game.step(state, inputs);
      clearPending();
      return {
        state: next,
        tick: tick + 1,
        commit(observe?: (before: State, after: State, inputs: readonly (Input | null)[]) => void) {
          const before = state;
          state = next;
          tick++;
          observe?.(before, state, inputs);
          try {
            capture?.record(inputs, state);
          } catch {
            capture = undefined;
            console.error("Discarded room capture. Check session limits and JSON compatibility.");
          }
        },
      };
    },
    advance(observe?: (before: State, after: State, inputs: readonly (Input | null)[]) => void) {
      this.prepare()?.commit(observe);
    },
    finish() {
      begin();
      finished = true;
      save();
    },
  };
}

/** Compute deadlines from a fixed origin. Drop excess debt after a stall. */
export function stepClock(tickMs: number, origin: number, limit: number) {
  let elapsed = 0;
  return (now: number) => {
    const due = Math.floor((now - origin) / tickMs + 1e-9);
    const steps = Math.min(limit, due - elapsed);
    elapsed = due;
    return { steps, delay: Math.max(1, Math.ceil((elapsed + 1) * tickMs - (now - origin) - 1e-9)) };
  };
}

export function roomTimer<State>(game: Pick<Rules<State, unknown>, "tickMs" | "cadence">) {
  const { tickMs, cadence } = game;
  const limit = cadence?.maxCatchUp ?? 4;
  // A Node timer runs at full speed for a value outside this range.
  if (!Number.isFinite(tickMs) || tickMs < 1 || tickMs > 2147483647)
    throw new RangeError("Use a number from 1 to 2147483647 for tickMs.");
  if (
    cadence &&
    (!Number.isSafeInteger(cadence.every) ||
      cadence.every < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 64)
  )
    throw new RangeError("Use a positive integer cadence.every and 1–64 catch-up steps.");
  return {
    backlog: cadence ? limit : 0,
    due(tick: number, state: State) {
      return !cadence || tick % cadence.every === 0 || cadence.urgent?.(state) === true;
    },
    start(step: () => void) {
      if (!cadence) {
        const timer = setInterval(step, tickMs);
        return () => clearInterval(timer);
      }
      const clock = stepClock(tickMs, performance.now(), limit);
      let stopped = false;
      function wake() {
        const { steps, delay } = clock(performance.now());
        timer = setTimeout(wake, delay);
        for (let i = 0; i < steps && !stopped; i++) step();
      }
      let timer = setTimeout(wake, Math.ceil(tickMs - 1e-9));
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
  };
}
