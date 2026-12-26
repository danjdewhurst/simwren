import { type Game, type PrivateGame, playerView, type Snapshot } from "./game.ts";
import { createRandom } from "./random.ts";
import { type RoomOptions, roomSettings } from "./server/rooms.ts";
import { createHost, createRoomHost } from "./server/host.ts";
import { movableClock } from "./testing/clock.ts";
import { type Divergence, divergenceOf, repeatSteps, replayTrace, retestFrames } from "./testing/replay.ts";
import { type FuzzOptions, type FuzzResult, fuzzGame } from "./testing/fuzz.ts";
import {
  type BotMatch,
  type ProjectResult,
  runFromState,
  type PlaytestWatch,
  watchPlaytest,
} from "./testing/runner.ts";
import { type SweepOptions, type SweepReport, sweepSeeds } from "./testing/sweep.ts";
import { createTraceRecorder, type Trace, validateJson, validateTrace } from "./testing/trace.ts";

type Settings<State, Input, View> = Omit<BotMatch<State, Input, View>, "onStep"> & {
  gameId: string;
  rulesRevision: string;
  /**
   * Return a failure reason or undefined. This must hold in every match, however the players act.
   * Runs before check in playtest and retest. Fuzz runs only this callback, because check may describe the bots' route.
   * Retest a fuzz trace with `retestInvariant` for the same reason.
   */
  invariant?: (state: State, tick: number) => string | undefined;
  /**
   * List commands that a player could send from this view, so fuzz also tries actions that no bot uses.
   * The list can include commands that `legal` refuses. Fuzz reads the first 1000 items.
   */
  commands?: (view: View, slot: number) => readonly Input[];
  /** Optional JSON data for developer output. Do not include private hands or credentials. */
  report?: (state: State) => Record<string, unknown>;
  /**
   * Return the start of the match for an unsigned 32-bit seed. The same seed must give the same state.
   * Adds `seeded` and `sweep` to the project. All other calls still start from the game's `initial`.
   */
  start?: (seed: number) => State;
};

function assertionsPassed(ticks: number) {
  return { ok: true as const, ticks };
}

function incomplete(tick: number) {
  return {
    ok: false as const,
    code: "incomplete" as const,
    tick,
    reason: "Match did not finish within the recorded inputs.",
  };
}

type RetestResult<End> = ReturnType<typeof retestFrames<unknown, unknown, End>>;

export interface Project<State = unknown, Input = unknown> {
  readonly gameId: string;
  readonly rulesRevision: string;
  /** One bot per slot, for `simwren dev --bots`. Each needs the view of its own game. Older projects lack it. */
  readonly bots?: readonly ((view: never, tick: number) => Input | null)[];
  /** An error from the rules, a bot or another callback reaches the caller. */
  playtest(): {
    result: ProjectResult<State>;
    trace: Trace<State, Input>;
    summary: {
      ok: boolean;
      gameId: string;
      ticks: number;
      repeatable: boolean;
      /** The first tick and field that differed on replay. */
      divergence?: Divergence;
      /** Why private rooms cannot host this game. The match itself can still pass. */
      note?: string;
      report?: Record<string, unknown>;
    };
  };
  replay(trace: unknown): ReturnType<typeof replayTrace>;
  /** Check recorded inputs with current assertions, independent of replay equality. */
  retest?(trace: unknown): RetestResult<ReturnType<typeof assertionsPassed>>;
  /** Require the match to finish within the recorded inputs. */
  retestCompletion?(trace: unknown): RetestResult<ReturnType<typeof incomplete>>;
  /**
   * Retest with the invariant but not the check. Use it for a fuzz trace, which leaves the route of the bots.
   * The invariant stops with the match, but the retest plays any recorded steps after the end.
   * `requireDone` also requires the match to finish within the recorded inputs. Older projects lack it.
   */
  retestInvariant?(
    trace: unknown,
    options?: { readonly requireDone?: boolean },
  ): RetestResult<ReturnType<typeof assertionsPassed> | ReturnType<typeof incomplete>>;
  /** Play disturbed bot matches and return the shortest failure found. Older projects lack it. */
  fuzz?(options?: FuzzOptions): FuzzResult<State, Input>;
  /**
   * Project a recorded state to the snapshot that one player receives with every seat connected.
   * It runs no rules step. A slot that the game does not have throws RangeError. Older projects lack it.
   */
  snapshot?(state: unknown, slot: number, tick?: number): Snapshot<unknown>;
  /**
   * The same project with every match started from `start(seed)`, including each round and room of its hosts.
   * A rule that restarts with `this.initial()` keeps the seed too, if the game is a plain object.
   * Present only with a `start` setting. A trace does not store the seed, so replay and retest it with the same seed.
   */
  seeded?(seed: number): Project<State, Input>;
  /** Play the bots on consecutive seeds and summarize the results. Present only with a `start` setting. */
  sweep?(options?: SweepOptions): SweepReport;
  createHost(files: Parameters<typeof createHost>[1]): ReturnType<typeof createHost>;
  /** Older projects can continue to use dev without supporting private rooms. */
  createRoomHost?(
    files: Parameters<typeof createRoomHost>[1],
    options?: Pick<RoomOptions<unknown, unknown>, "allowRequest" | "maxRooms" | "onEvent">,
  ): ReturnType<typeof createRoomHost>;
}

// Older project adapters can still serve existing commands without these methods.
type DefinedProject<State, Input> = Project<State, Input> &
  Required<
    Pick<Project<State, Input>, "retest" | "retestCompletion" | "retestInvariant" | "fuzz" | "snapshot">
  >;

// NoInfer covers the whole settings type. Around each parameter it would widen the strings in a `commands` list.
/** Define one trusted game for the local CLI. Game initialization must be repeatable. */
export function defineProject<State, Input>(
  game: Game<State, Input>,
  settings: NoInfer<Settings<State, Input, State>>,
): DefinedProject<State, Input>;
export function defineProject<State, Input, View>(
  game: PrivateGame<State, Input, View>,
  settings: NoInfer<Settings<State, Input, View>>,
): DefinedProject<State, Input>;
export function defineProject<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  settings: Settings<State, Input, State | View>,
): DefinedProject<State, Input> {
  return createProject(game, settings, settings);
}

function isPlain(game: object) {
  const prototype = Object.getPrototypeOf(game);
  return prototype === null || prototype === Object.prototype;
}

/** Copy a plain game with its getters. The copy can take new values even if the game is frozen. */
function copyGame<Rules extends object>(game: Rules, initial?: () => unknown): Rules {
  const fields: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(game);
  if (initial) fields.initial = { value: initial, enumerable: true };
  return Object.create(Object.getPrototypeOf(game), fields);
}

/**
 * A seeded copy passes the captured identity, so a later edit to the settings cannot change it.
 * It also passes the original game, so a new seed never wraps the rules of an earlier one. A plain game is copied
 * before any rule runs, so a value that a rule keeps on `this` never reaches a seeded copy.
 */
function createProject<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  settings: Settings<State, Input, State | View>,
  { gameId, rulesRevision }: { gameId: string; rulesRevision: string },
  original = isPlain(game) ? copyGame(game) : game,
): DefinedProject<State, Input> {
  if (
    typeof gameId !== "string" ||
    !gameId.trim() ||
    typeof rulesRevision !== "string" ||
    !rulesRevision.trim()
  ) {
    throw new TypeError("Supply a nonempty gameId and rulesRevision.");
  }
  const invariant = settings.invariant?.bind(settings);
  const own = settings.check?.bind(settings);
  const check =
    invariant && own
      ? (state: State, tick: number) => invariant(state, tick) ?? own(state, tick)
      : (invariant ?? own);
  function retest<End>(
    trace: unknown,
    assertion: typeof check,
    onEnd: (tick: number) => End,
    done?: (state: State) => boolean,
  ) {
    validateTrace(trace);
    if (trace.gameId !== gameId) throw new RangeError("Select a project with the recorded gameId.");
    return retestFrames(game, trace, assertion, onEnd, done);
  }
  let note: string | undefined;
  try {
    roomSettings(game);
  } catch (error) {
    // A single room can still run most of these games.
    note = `Private rooms cannot host this game. ${(error as Error).message}`;
  }
  const done = settings.done.bind(settings);
  const start = settings.start?.bind(settings);
  function seeded(seed: number) {
    // Reject an invalid seed now. The generator also turns -0 into 0, which JSON can store.
    const { state } = createRandom(seed);
    const initial = () => start?.(state);
    // A rule can restart the match with this.initial() and keep the result on `this`, so each seed has its own copy.
    // A class instance needs its own private fields, so any game with another prototype runs on the original.
    const rules: typeof game = isPlain(original)
      ? copyGame(original, initial)
      : // The empty target lets a frozen game pass the proxy checks.
        new Proxy(Object.create(original), {
          get(_, key) {
            if (key === "initial") return initial;
            const value = Reflect.get(original, key, original);
            return typeof value === "function" ? value.bind(original) : value;
          },
        });
    return createProject(rules, settings, { gameId, rulesRevision }, original);
  }
  /** Replay with other clock values, then repeat some steps out of order, as a host with several rooms does. */
  function replayElsewhere(trace: Trace<State, Input>) {
    const clock = movableClock();
    try {
      return clock.later(
        () => divergenceOf(replayTrace(game, trace, rulesRevision)) ?? repeatSteps(game, trace),
      );
    } finally {
      clock.restore();
    }
  }
  return Object.freeze<DefinedProject<State, Input>>({
    gameId,
    rulesRevision,
    bots: settings.bots,
    playtest(options?: PlaytestWatch) {
      const initial = game.initial();
      const recorder = createTraceRecorder<State, Input>(gameId, rulesRevision, initial);
      const match = {
        bots: settings.bots,
        maxTicks: settings.maxTicks,
        done: settings.done.bind(settings),
        check,
        onStep: recorder.record,
      };
      let tick: number | null = 0;
      try {
        const result = runFromState(game, match, initial, "room", next => {
          tick = next;
        });
        tick = null;
        const trace = recorder.snapshot();
        // A mutation can also break a shared initial state, so a replay proves nothing.
        const mutated = !result.ok && result.code === "mutation";
        const divergence = mutated ? undefined : replayElsewhere(trace);
        const repeatable = !mutated && !divergence;
        const summary = {
          ok: result.ok && repeatable,
          gameId,
          ticks: result.ticks,
          repeatable,
          ...(divergence ? { divergence } : {}),
          ...(note === undefined ? {} : { note }),
          ...(result.ok && settings.report ? { report: settings.report(result.state) } : {}),
        };
        validateJson(summary, "$.summary");
        return { result, trace, summary };
      } catch (error) {
        options?.onThrow?.({ tick, trace: recorder.snapshot });
        throw error;
      }
    },
    retest: trace => retest(trace, check, assertionsPassed),
    retestCompletion: trace => retest(trace, check, incomplete, done),
    // Without an invariant both report the missing callback, even when done alone could end the match.
    retestInvariant(trace, { requireDone = false } = {}) {
      if (!invariant) return retest(trace, undefined, assertionsPassed);
      if (requireDone) return retest(trace, invariant, incomplete, done);
      // A fuzz trace can go on after the end. As in fuzz, only the rules must hold there.
      let ended = false;
      const running = (state: State, tick: number) => {
        if (ended) return undefined;
        const reason = invariant(state, tick);
        ended = reason === undefined && done(state);
        return reason;
      };
      return retest(trace, running, assertionsPassed);
    },
    fuzz: options =>
      fuzzGame(
        game,
        {
          bots: settings.bots,
          maxTicks: settings.maxTicks,
          done: settings.done.bind(settings),
          check: invariant,
          commands: settings.commands?.bind(settings),
        },
        { gameId, rulesRevision },
        options,
      ),
    replay(trace) {
      validateTrace(trace);
      if (trace.gameId !== gameId) throw new RangeError("Select a project with the recorded gameId.");
      return replayTrace(game, trace, rulesRevision);
    },
    snapshot(state, slot, tick = 0) {
      if (!Number.isInteger(slot) || slot < 0 || slot >= game.slots)
        throw new RangeError(`Choose a slot from 0 to ${game.slots - 1}.`);
      const connected = Array<boolean>(game.slots).fill(true);
      return { slot, connected, state: playerView(game, state as State, slot), tick, ack: 0 };
    },
    createHost: files => createHost(game, files),
    createRoomHost: (files, options) => createRoomHost(game, files, options),
    ...(start && {
      seeded,
      sweep: (options?: SweepOptions) =>
        sweepSeeds(gameId, (seed, onThrow) => watchPlaytest(seeded(seed), onThrow), options),
    }),
  });
}
