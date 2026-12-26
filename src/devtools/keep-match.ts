import type { Server } from "node:http";
import { matchOf, slotsOf } from "../server.ts";
import { fieldPath, TraceValidationError, validateJson } from "../testing/trace.ts";
import type { SeatedTabs, seatMemory } from "./seat-memory.ts";

/** The match waits this long for the tabs of its players. */
export const keepWaitMs = 5000;

/** What happened to the match in a reload. */
export type MatchChange = { kept: true; tick: number } | { kept: false; reason: string; error?: unknown };

/** The match of a replaced room. `players` has the tab key of each connected slot. */
interface Checkpoint {
  readonly state: string;
  readonly tick: number;
  readonly players: ReadonlyMap<number, string>;
}

function kind(value: unknown) {
  return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}

/** The first path with another JSON type, or with a key that only one of two JSON values has. */
export function changedShape(before: unknown, after: unknown, path = "$"): string | undefined {
  const type = kind(before);
  if (type !== kind(after)) return path;
  if (type !== "object" && type !== "array") return undefined;
  const [old, next] = [before, after] as [Record<string, unknown>, Record<string, unknown>];
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    const child = fieldPath(path, key, type === "array");
    if (!Object.hasOwn(old, key) || !Object.hasOwn(next, key)) return child;
    const changed = changedShape(old[key], next[key], child);
    if (changed) return changed;
  }
  return undefined;
}

/** Check that a state is plain JSON, so its copy is exact. */
function plain(state: unknown) {
  validateJson(state, "$");
  return state;
}

/** Continue a match in the room that replaces its room. */
export function matchKeeper(
  { keyOf, buildOf }: Pick<ReturnType<typeof seatMemory>, "keyOf" | "buildOf">,
  changed: (change: MatchChange) => void,
  waitMs = keepWaitMs,
) {
  /** A match that still waits for its players or for its first step in the new room. */
  let pending: Checkpoint | undefined;

  /** Return a checkpoint, a reason against it, or nothing if no match runs. */
  function read(from: Server, { players, extra }: SeatedTabs): Checkpoint | string | undefined {
    if (pending) return pending;
    const match = matchOf(from)?.read();
    if (!match) return "the host of this project cannot keep a match";
    if (match.failed) return "the last match stopped with an error";
    // At tick 0 the new initial state is what the author wants to see.
    if (!match.slots.length || match.tick === 0) return undefined;
    const unknown = match.slots.filter(slot => !players.has(slot));
    if (unknown.length)
      return unknown.every(slot => extra.has(slot))
        ? "a practice bot played. Use dev --bots to keep a match with bots"
        : "a player left or has no tab key";
    try {
      return { state: JSON.stringify(plain(match.state)), tick: match.tick, players };
    } catch (error) {
      const where = error instanceof TraceValidationError ? ` at ${error.path}: ${error.reason}` : "";
      return `the state is not plain JSON${where}`;
    }
  }

  /** Return a reason to start a new match, or undefined. `build` is the number of the new build. */
  function move(from: Server, to: Server, tabs: SeatedTabs, build: number): string | undefined {
    const last = read(from, tabs);
    pending = undefined;
    if (last === undefined || typeof last === "string") return last;
    // Each room gets its own object, so a replaced room that closes cannot settle the match of the next one.
    const checkpoint = { ...last };
    const [old, next] = [matchOf(from), matchOf(to)];
    if (!old || !next) return "the host of this project cannot keep a match";
    const [before, after] = [slotsOf(from), slotsOf(to)];
    if (before !== after) return `the number of seats changed from ${before} to ${after}`;
    try {
      const path = changedShape(plain(old.initial()), plain(next.initial()));
      if (path) return `${path} changed in the initial state`;
    } catch {
      return "the initial states cannot be compared";
    }
    pending = checkpoint;
    const { state, tick } = checkpoint;
    next.keep({
      tick,
      state: () => JSON.parse(state),
      slots: [...checkpoint.players.keys()],
      returns(slot, request) {
        const key = keyOf(request);
        if (key === undefined || checkpoint.players.get(slot) !== key) return false;
        return (buildOf(request) ?? build) === build || "outdated";
      },
      waitMs,
      settled(reason, error) {
        // A later reload can take the match while this room still closes.
        if (pending !== checkpoint) return;
        pending = undefined;
        changed(reason === undefined ? { kept: true, tick } : { kept: false, reason, error });
      },
    });
    return undefined;
  }

  return {
    move,
    /** The player starts a new match, so nothing waits. */
    forget() {
      pending = undefined;
    },
  };
}
