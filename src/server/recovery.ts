import { createHash } from "node:crypto";
import { encodeSave, isSaveGameId, maxSaveBytes, readSave, SaveError } from "./saves.ts";
import { openPrivateDatabase, sqliteRoomStatements } from "./sqlite.ts";

export interface RoomRecovery<State> {
  /** A dedicated SQLite file for this host. */
  path: string;
  /** Include the rules revision in this ID. */
  gameId: string;
  acceptsState(value: unknown): value is State;
}

export interface Checkpoint<State> {
  roomId: string;
  state: State;
  tick: number;
  epoch: number;
  seats: { token: string; replacement?: string; expires: number; profile?: string; version?: 1 | 2 }[];
}

export function fingerprint(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function natural(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER
  );
}

/** The checksum covers the game ID in the record, which can differ from the ID of this host. */
function recordedGame(data: string) {
  try {
    const value: unknown = JSON.parse(data);
    if (value && typeof value === "object" && "gameId" in value && typeof value.gameId === "string")
      return value.gameId;
  } catch {
    // The full check reports the damage.
  }
  return "";
}

/** A full room commits before publication. One process owns the database until stop. */
export function openRecovery<State>(options: RoomRecovery<State>, slots: number, limit: number) {
  const codec = checkpointCodec(options, slots, limit);
  const db = openPrivateDatabase(options.path);
  try {
    const { load, put, remove } = sqliteRoomStatements(db);
    const { restored, expired } = codec.load(load());
    for (const id of expired) remove.run(id);
    return {
      restored,
      write(record: Checkpoint<State>) {
        put.run(record.roomId, codec.encode(record));
      },
      remove(id: string) {
        remove.run(id);
      },
      close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function checkpointCodec<State>(
  options: Omit<RoomRecovery<State>, "path">,
  slots: number,
  limit: number,
  combined = false,
) {
  const { gameId, acceptsState } = options;
  if (!isSaveGameId(gameId) || typeof acceptsState !== "function")
    throw new TypeError("Supply a recovery game ID and state validator.");
  const restored: Checkpoint<State>[] = [];
  const tokens = new Set<string>();
  const expired: string[] = [];
  /** The parts of a record that do not depend on the current rules. */
  function sealed(value: unknown): value is Checkpoint<unknown> {
    if (!value || typeof value !== "object") return false;
    const record = value as Partial<Checkpoint<unknown>>;
    return (
      typeof record.roomId === "string" &&
      /^[a-f0-9-]{36}$/.test(record.roomId) &&
      natural(record.tick) &&
      natural(record.epoch) &&
      Array.isArray(record.seats) &&
      record.seats.length > 0 &&
      record.seats.every(
        seat =>
          seat &&
          natural(seat.expires) &&
          typeof seat.token === "string" &&
          /^[a-f0-9]{64}$/.test(seat.token) &&
          (seat.replacement === undefined ||
            (typeof seat.replacement === "string" && /^[a-f0-9]{64}$/.test(seat.replacement))),
      )
    );
  }
  /** Only a persistent host links its seats to player saves. */
  function linked(record: Checkpoint<unknown>) {
    return record.seats.every(({ profile, version }) =>
      combined
        ? (version === 1 || version === 2) && typeof profile === "string" && /^[a-f0-9]{64}$/.test(profile)
        : profile === undefined,
    );
  }
  function fits(record: Checkpoint<unknown>): record is Checkpoint<State> {
    return record.seats.length === slots && acceptsState(record.state);
  }
  function load(rows: Iterable<{ id?: unknown; data?: unknown }>) {
    for (const { id, data } of rows) {
      if (typeof id !== "string" || typeof data !== "string") throw new Error("Invalid room record.");
      const owner = recordedGame(data);
      const { version, progress } = readSave(data, owner, fingerprint(id), sealed);
      if (version !== 2) throw new Error("Expected a checksummed room checkpoint.");
      if (progress.roomId !== id) throw new Error("Invalid room ID.");
      if (progress.seats.some(seat => seat.expires <= Date.now())) {
        // Nobody can resume it, so the current rules do not have to accept it.
        expired.push(id);
        continue;
      }
      const remedy = `Start the previous build to finish the match, wait until its reconnect time ends or delete row ${id} from simwren_rooms.`;
      if (owner !== gameId)
        throw new SaveError(
          "unsupported",
          `A saved match belongs to another game or rules revision, ${owner}. ${remedy}`,
        );
      if (!linked(progress))
        throw new SaveError(
          "unsupported",
          `A saved match comes from a host ${combined ? "without" : "with"} combined player saves. ${remedy}`,
        );
      if (!fits(progress))
        throw new SaveError(
          "progress",
          `The game rejected the state or slot count of a saved match. ${remedy}`,
        );
      for (const seat of progress.seats) {
        for (const key of [seat.token, seat.replacement]) {
          if (!key) continue;
          if (tokens.has(key)) throw new Error("Duplicate room credential.");
          tokens.add(key);
        }
      }
      if (restored.length >= limit) throw new Error("Increase maxRooms to restore all active rooms.");
      restored.push(progress);
    }
    return { restored, expired };
  }
  function encode(record: Checkpoint<State>) {
    if (!sealed(record) || !linked(record) || !fits(record))
      throw new Error("Game rejected room checkpoint.");
    let text: string;
    try {
      text = encodeSave(gameId, fingerprint(record.roomId), record, 2);
    } catch (error) {
      // The save format blames player progress. Here the room state is too large.
      if (error instanceof SaveError && error.code === "size")
        throw new Error("Room record exceeds 1 MiB. Reduce the room state.");
      throw error;
    }
    // Leave room for all provisional SHA-256 hashes and wider counters on resume.
    const reserve = record.seats.reduce(
      (bytes, seat) => bytes + (seat.replacement ? 0 : 81) + 16 - String(seat.expires).length,
      32 - String(record.tick).length - String(record.epoch).length,
    );
    if (Buffer.byteLength(text) + reserve > maxSaveBytes)
      throw new Error("Reduce room state to leave space for seat rotation.");
    return text;
  }
  return { load, encode };
}
