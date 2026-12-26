import { acceptsCommand, type Game, type PrivateGame, playerView } from "../game.ts";
import { oversize } from "../limits.ts";
import { firstDifference } from "./replay.ts";
import { fieldPath, type Trace, TraceValidationError, validateJson } from "./trace.ts";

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
  | { ok: false; code: "config" | "assertion" | "budget"; tick: number; reason: string }
  | {
      ok: false;
      code: "input";
      tick: number;
      reason: string;
      slot: number;
      /** The first 200 characters of the refused command as JSON text. */
      command: string;
    }
);

type Failed = Mutation | { ok: false; code: "assertion"; tick: number; reason: string };

/** Project playtests also detect edits to existing data. */
export type ProjectResult<State> = RunResult<State> | ({ state: State; ticks: number } & Mutation);

/** @internal A playtest that threw. */
export interface ThrownMatch {
  /** Tick of the callback that threw, or null if the match had already ended. */
  tick: number | null;
  /** Copy the completed steps. */
  trace(): Trace;
}

/** @internal */
export interface PlaytestWatch {
  /** Runs before the playtest throws an error from the match. */
  onThrow?(match: ThrownMatch): void;
}

/** @internal Run a playtest that can report where it threw. The public type of `playtest` has no such option. */
export function watchPlaytest<Result>(
  project: { playtest(options?: PlaytestWatch): Result },
  onThrow?: (match: ThrownMatch) => void,
) {
  return project.playtest({ onThrow });
}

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

/** @internal */
export const doneAtStart = "done returned true before the first step, so no rule ran";
const maxCommandText = 200;
const lossyTypes = new Set(["bigint", "symbol", "undefined"]);

/** Show a refused command in one short line. It can be any value, so mark what JSON would hide or refuse. */
function commandText(command: unknown) {
  let text: string;
  try {
    text = JSON.stringify(command, (_, value: unknown) => {
      if (typeof value === "function") return "<function>";
      if (Object.is(value, -0)) return "<-0>";
      const hidden = typeof value === "number" ? !Number.isFinite(value) : lossyTypes.has(typeof value);
      return hidden ? `<${String(value)}>` : value;
    });
  } catch {
    return "a value without JSON text";
  }
  // Do not leave half of a character at the cut.
  return text.length > maxCommandText
    ? `${text.slice(0, maxCommandText).replace(/[\uD800-\uDBFF]$/, "")}...`
    : text;
}

/** @internal A live room keeps stepping after the end of a match, so project checks also run these ticks. */
export const restTicks = 10;

interface Lost {
  /** Path from the value that was searched, for example `.hand[0]`. */
  at: string;
  reason: string;
}

/** Call toJSON as JSON.stringify does. A Date, for example, chooses its own JSON text. */
function serialized(value: unknown, key: string): unknown {
  return value !== null &&
    typeof value === "object" &&
    "toJSON" in value &&
    typeof value.toJSON === "function"
    ? value.toJSON(key)
    : value;
}

/** Find data that JSON drops or changes. An undefined field and the sign of -0 make no difference to a client. */
function findLost(value: unknown, ancestors: Set<object>): Lost | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number")
    return Number.isFinite(value) ? undefined : { at: "", reason: `JSON changes ${value} to null` };
  if (typeof value !== "object") return { at: "", reason: `JSON cannot store the type ${typeof value}` };
  if (ancestors.has(value)) return { at: "", reason: "remove the circular reference" };
  ancestors.add(value);
  if (Array.isArray(value)) {
    // Count, because a method such as forEach skips a hole.
    for (let index = 0; index < value.length; index++) {
      const lost = findLost(serialized(value[index], String(index)), ancestors);
      if (lost) return { at: `[${index}]${lost.at}`, reason: lost.reason };
    }
  } else {
    const prototype = Object.getPrototypeOf(value);
    const keys = Object.keys(value);
    if (prototype !== Object.prototype && prototype !== null) {
      // A Map has no fields of its own. A class instance keeps its fields.
      if (!keys.length || ArrayBuffer.isView(value))
        return {
          at: "",
          reason: `JSON does not keep the data of a ${prototype.constructor?.name ?? "class"}`,
        };
    }
    for (const key of keys) {
      const child = serialized((value as Record<string, unknown>)[key], key);
      if (child === undefined) continue;
      const lost = findLost(child, ancestors);
      if (lost) return { at: fieldPath("", key, false) + lost.at, reason: lost.reason };
    }
  }
  ancestors.delete(value);
}

/** @internal Return a reason if a browser would not receive the view as the rules returned it. A toJSON can throw. */
export function viewDefect(view: unknown, slot: number) {
  const lost = findLost(serialized(view, "state"), new Set());
  return lost && `The view for slot ${slot} is not JSON at $${lost.at}: ${lost.reason}`;
}

/** @internal A live room asks for an urgent snapshot only on the ticks that the cadence skips. */
export function skipsSnapshot({ cadence }: Pick<Game<never, never>, "cadence">, tick: number) {
  return cadence?.urgent !== undefined && tick > 0 && tick % cadence.every !== 0;
}

/**
 * @internal Share the exact initial state with a project recorder.
 * With "mutations", compare the state and inputs around each callback. This needs JSON states. "room" adds everything
 * else that a live room needs: project every state for every slot, limit the size of a command, refuse a match that
 * is done before the first step and run some ticks after the end.
 * onTick receives the tick of the callbacks that run next, so a caller can place an error that one throws.
 */
export function runFromState<State, Input, View>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  match: BotMatch<State, Input, State | View>,
  initialState: State,
  checks?: "mutations" | "room",
  onTick?: (tick: number) => void,
): ProjectResult<State> {
  const { maxTicks } = match;
  const strict = checks !== undefined;
  const live = checks === "room";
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

  let views: unknown[] = [];
  /** Use a new state as a live room does before it sends a snapshot. */
  function show(current: State, tick: number, before: string): Failed | undefined {
    if (skipsSnapshot(game, tick)) {
      game.cadence?.urgent?.(current);
      const mutation = findMutation("state", before, current, tick, "cadence.urgent");
      if (mutation) return mutation;
    }
    views = [];
    for (let slot = 0; game.view && slot < game.slots; slot++) {
      const view = game.view(current, slot);
      const reason = viewDefect(view, slot);
      const mutation = findMutation("state", before, current, tick, `view for slot ${slot}`);
      if (mutation) return mutation;
      if (reason) return { ok: false, code: "assertion", tick, reason };
      views.push(view);
    }
    return undefined;
  }

  /** Step on without commands after the end. These ticks are not part of the match, so check does not run. */
  function rest(): Failed | undefined {
    let current = state;
    for (let tick = ticks + 1; tick <= ticks + restTicks; tick++) {
      onTick?.(tick);
      const before = JSON.stringify(current);
      const inputs = Array<Input | null>(game.slots).fill(null);
      const frame = JSON.stringify(inputs);
      const next = game.step(current, inputs);
      const mutation =
        findMutation("state", before, current, tick, "step") ??
        findMutation("inputs", frame, inputs, tick, "step");
      if (mutation) return mutation;
      validateJson(next, `$.steps[${tick - 1}].expectedState`);
      current = next;
      const failed = show(current, tick, JSON.stringify(current));
      if (failed) return failed;
    }
    return undefined;
  }

  for (;;) {
    onTick?.(ticks);
    const before = strict ? JSON.stringify(state) : undefined;
    const changed = (tick: number, source: string) =>
      before === undefined ? undefined : findMutation("state", before, state, tick, source);

    const reason = match.check?.(state, ticks);
    let mutation = match.check && changed(ticks, "check");
    if (mutation) return { ...mutation, state, ticks };
    if (reason !== undefined) return { ok: false, state, ticks, tick: ticks, code: "assertion", reason };
    const failed = live && before !== undefined ? show(state, ticks, before) : undefined;
    if (failed) return { ...failed, state, ticks };
    const complete = match.done(state);
    mutation = changed(ticks, "done");
    if (mutation) return { ...mutation, state, ticks };
    if (complete) {
      // Zero only checks the initial state.
      if (!live || maxTicks === 0) return { ok: true, state, ticks };
      const failed =
        ticks === 0 ? ({ ok: false, code: "config", tick: 0, reason: doneAtStart } as const) : rest();
      return failed ? { ...failed, state, ticks } : { ok: true, state, ticks };
    }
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
    onTick?.(tick);
    const inputs: (Input | null)[] = [];
    const texts: string[] = [];
    const invalid: unknown[] = [];
    for (const [slot, bot] of bots.entries()) {
      const view = (live && game.view ? views[slot] : playerView(game, state, slot)) as State | View;
      mutation = game.view && !live ? changed(tick, `view for slot ${slot}`) : undefined;
      if (mutation) return { ...mutation, state, ticks };
      let input = bot(view, tick);
      mutation = changed(tick, `bot in slot ${slot}`);
      if (mutation) return { ...mutation, state, ticks };
      if (strict && input !== null) {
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
      const source = `accepts or legal for slot ${slot}`;
      const edit = (command: Input, before: string | undefined) =>
        changed(tick, source) ??
        (before === undefined
          ? undefined
          : findMutation("inputs", before, command, tick, source, `$[${slot}]`));
      const refuse = (describe: (command: string) => string) => {
        // The rules can have normalized the decoded copy itself, so show the command as the bot sent it.
        const command = commandText(text === undefined ? input : JSON.parse(text));
        const reason = describe(command);
        return { ok: false, state, ticks, tick, code: "input", reason, slot, command } as const;
      };
      // Follow the match queue: a live room checks the raw command first and stores the normalized one.
      let command: Input = input;
      let canonical = text;
      let accepted = true;
      if (game.normalizeInput) {
        accepted = game.accepts(input);
        mutation = edit(input, text);
        if (mutation) return { ...mutation, state, ticks };
        if (accepted) {
          // The rules can edit a decoded command. Without checks, this is still the bot's own object.
          command = game.normalizeInput(text === undefined ? structuredClone(input) : input);
          if (text !== undefined) {
            try {
              validateJson(command, `$.steps[${ticks}].inputs[${slot}]`);
              canonical = JSON.stringify(command);
            } catch (error) {
              invalid.push(error);
              canonical = undefined;
            }
          }
        }
      }
      accepted &&= acceptsCommand(game, state, slot, command);
      mutation = edit(command, canonical);
      if (mutation) return { ...mutation, state, ticks };
      if (!accepted) return refuse(sent => `Check the invalid command from bot in slot ${slot}: ${sent}`);
      const size = live && text && oversize(text);
      if (size) return refuse(() => `The command from bot in slot ${slot} ${size}`);
      inputs[slot] = command;
    }
    // Report a rejected command first. A trace cannot store an accepted one that is not JSON.
    if (invalid.length) throw invalid[0];
    const frame = strict ? JSON.stringify(inputs) : undefined;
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
