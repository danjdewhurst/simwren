import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { TraceValidationError, validateJson } from "../testing/trace.ts";
import { createLocalSaveStore, isSaveGameId, maxSaveBytes, SaveError } from "./saves.ts";

/** Pure server rules. Change schema whenever a stored state or change acquires a new meaning. */
export interface WorldRules<State, Change> {
  schema: number;
  initial(): State;
  acceptsState(value: unknown): value is State;
  acceptsChange(value: unknown): value is Change;
  apply(state: State, change: Change): State;
  /** Reject unknown older schemas by throwing. */
  migrate?(schema: number, state: unknown): State;
}

/** No mutation occurred. A stale request may already have succeeded on an earlier attempt. */
export class WorldConflict extends Error {
  readonly code: "busy" | "closed" | "stale";
  constructor(code: WorldConflict["code"]) {
    super(`World request refused (${code}). Read the committed snapshot before a new request.`);
    this.name = "WorldConflict";
    this.code = code;
  }
}

const limit = 32;
const journalKey = "0".repeat(64);
function checkpointKey(revision: number) {
  return (revision % 2 === 0 ? "1" : "2").repeat(64);
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function natural(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parse(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  validateJson(value, "$");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new SyntaxError("Invalid world record.");
  return value as Record<string, unknown>;
}

/**
 * Own one private local directory until close. A revision identifies one committed
 * state. Retry with the original expected revision, never a fresh one.
 */
export async function openWorld<State, Change>(
  directory: string,
  worldId: string,
  rules: WorldRules<State, Change>,
) {
  const { schema } = rules;
  if (!isSaveGameId(worldId) || !natural(schema) || !schema)
    throw new RangeError("Use a save game ID and a positive world schema.");
  const store = createLocalSaveStore(directory);
  let revision = 0;
  let base: State;
  let state: State;
  let changes: Change[] = [];
  let busy = false;
  let closed = false;

  function checked(value: unknown) {
    // Reserve both journal wrappers now, before this state becomes a future base.
    validateJson({ data: { base: value } }, "$");
    const stored: unknown = JSON.parse(JSON.stringify(value));
    if (!rules.acceptsState(stored)) throw new SaveError("progress", "Game rejected world state.");
    return stored;
  }

  function step(before: State, change: Change) {
    return checked(rules.apply(structuredClone(before), structuredClone(change)));
  }

  /** Let the host run its matches between the steps, because each one copies and checks the whole state. */
  async function replay(start: State, log: readonly Change[]) {
    let result = start;
    for (const change of log) {
      result = step(result, change);
      await setImmediate();
    }
    return result;
  }

  function encode(next: number, start: State, log: Change[], result: State) {
    if (!natural(next)) throw new RangeError("World revision exhausted.");
    const header = { format: "simwren-world", version: 1, worldId, schema, revision: next };
    const checkpoint = { ...header, state: result };
    const data = { ...header, base: start, changes: log, checkpoint: digest(checkpoint) };
    validateJson({ data }, "$");
    validateJson(checkpoint, "$");
    const journal = JSON.stringify({ data, checksum: digest(data) });
    return { next, start, log, result, journal, checkpoint: JSON.stringify(checkpoint) };
  }

  async function publish(files: ReturnType<typeof encode>) {
    const { next, start, log, result, journal, checkpoint } = files;
    // The journal rename is the commit point. An orphan checkpoint cannot
    // advance the world, even if the process exits between these writes.
    if (next > 0) await store.write(worldId, checkpointKey(next), checkpoint);
    await store.write(worldId, journalKey, journal);
    if (next === 0) await store.write(worldId, checkpointKey(next), checkpoint);
    revision = next;
    base = start;
    changes = log;
    state = result;
  }

  async function load() {
    const text = await store.read(worldId, journalKey);
    if (text === undefined) {
      for (const slot of [0, 1]) {
        if ((await store.read(worldId, checkpointKey(slot))) !== undefined)
          throw new SaveError("corrupt", "Missing world journal. Restore a backup.");
      }
      const initial = checked(rules.initial());
      await publish(encode(0, initial, [], initial));
      return;
    }
    let journal: Record<string, unknown>;
    try {
      journal = parse(text);
    } catch (cause) {
      throw new SaveError("corrupt", "Restore a verified world journal.", { cause });
    }
    const { data, checksum } = journal;
    if (!data || typeof data !== "object" || digest(data) !== checksum)
      throw new SaveError("corrupt", "Restore a verified world journal.");
    const record = data as Record<string, unknown>;
    const { schema: previous, revision: at, changes: log, checkpoint } = record;
    if (
      record.format !== "simwren-world" ||
      record.version !== 1 ||
      record.worldId !== worldId ||
      !natural(previous) ||
      !previous ||
      previous > schema ||
      (previous !== schema && !rules.migrate)
    ) {
      throw new SaveError("unsupported", "Use a compatible host for this world and schema.");
    }
    if (
      !natural(at) ||
      !Array.isArray(log) ||
      log.length > limit ||
      log.length > at ||
      typeof checkpoint !== "string"
    )
      throw new SaveError("corrupt", "Invalid world history.");
    let cached: Record<string, unknown> | undefined;
    try {
      const raw = await store.read(worldId, checkpointKey(at));
      if (raw !== undefined) {
        const candidate = parse(raw);
        if (digest(candidate) === checkpoint) cached = candidate;
      }
    } catch (error) {
      if (
        !(
          error instanceof TraceValidationError ||
          error instanceof SyntaxError ||
          (error instanceof SaveError && ["size", "corrupt"].includes(error.code))
        )
      )
        throw error;
    }
    if (previous !== schema) {
      if (!cached || !rules.migrate)
        throw new SaveError(
          "corrupt",
          "Reopen with the previous rules to repair the checkpoint before migration.",
        );
      const migrated = checked(rules.migrate(previous, cached.state));
      await publish(encode(at + 1, migrated, [], migrated));
      return;
    }
    base = checked(record.base);
    if (!log.every(value => rules.acceptsChange(value)))
      throw new SaveError("progress", "Game rejected world history.");
    changes = log;
    revision = at;
    state = cached ? checked(cached.state) : await replay(base, changes);
    if (!cached) {
      const restored = { format: "simwren-world", version: 1, worldId, schema, revision, state };
      if (digest(restored) !== checkpoint)
        throw new SaveError("corrupt", "World replay differs. Check the game rules and schema.");
      await store.write(worldId, checkpointKey(at), JSON.stringify(restored));
    }
  }
  try {
    await load();
  } catch (error) {
    await store.close();
    throw error;
  }

  function snapshot() {
    return { revision, state: structuredClone(state), undoDepth: changes.length };
  }

  async function update(expected: number, operation: { change: Change } | null) {
    if (closed) throw new WorldConflict("closed");
    if (busy) throw new WorldConflict("busy");
    if (expected !== revision) throw new WorldConflict("stale");
    busy = true;
    try {
      if (operation) {
        validateJson({ data: { changes: [operation.change] } }, "$");
        // Predicates and rules must see the same representation as replay.
        const change: unknown = JSON.parse(JSON.stringify(operation.change));
        if (!rules.acceptsChange(change)) throw new SaveError("progress", "Game rejected world change.");
        const next = revision + 1;
        const result = step(state, change);
        let files = changes.length < limit ? encode(next, base, [...changes, change], result) : undefined;
        // A history that is full or does not fit starts again from the current state.
        if (!files || Buffer.byteLength(files.journal) > maxSaveBytes)
          files = encode(next, state, [change], result);
        await publish(files);
      } else {
        if (!changes.length) throw new RangeError("No world change to roll back.");
        const log = changes.slice(0, -1);
        await publish(encode(revision + 1, base, log, await replay(base, log)));
      }
      return snapshot();
    } finally {
      busy = false;
    }
  }
  return {
    snapshot,
    commit: (expected: number, change: Change) => update(expected, { change }),
    rollback: (expected: number) => update(expected, null),
    close() {
      if (busy) throw new Error("Await the current world write before close.");
      closed = true;
      return store.close();
    },
  };
}
