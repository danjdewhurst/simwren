import { createHash } from "node:crypto";
import { encodeSave, isSaveGameId, maxSaveBytes, readSave, SaveError } from "./saves.ts";
import { openPrivateDatabase } from "./sqlite.ts";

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

/** A full room commits before publication. One process owns the database until stop. */
export function openRecovery<State>(options: RoomRecovery<State>, slots: number, limit: number) {
  const codec = checkpointCodec(options, slots, limit);
  const db = openPrivateDatabase(options.path);
  try {
    db.exec(`PRAGMA locking_mode=EXCLUSIVE;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS simwren_rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      COMMIT;`);
    const remove = db.prepare("DELETE FROM simwren_rooms WHERE id = ?");
    const put = db.prepare("INSERT OR REPLACE INTO simwren_rooms(id, data) VALUES (?, ?)");
    const { restored, expired } = codec.load(
      db
        .prepare(
          "SELECT id, CASE WHEN length(CAST(data AS BLOB)) <= ? THEN data END AS data FROM simwren_rooms",
        )
        .iterate(maxSaveBytes),
    );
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
  function valid(value: unknown): value is Checkpoint<State> {
    if (!value || typeof value !== "object") return false;
    const record = value as Partial<Checkpoint<State>>;
    return (
      typeof record.roomId === "string" &&
      /^[a-f0-9-]{36}$/.test(record.roomId) &&
      natural(record.tick) &&
      natural(record.epoch) &&
      Array.isArray(record.seats) &&
      record.seats.length === slots &&
      record.seats.every(
        seat =>
          seat &&
          (combined
            ? (seat.version === 1 || seat.version === 2) &&
              typeof seat.profile === "string" &&
              /^[a-f0-9]{64}$/.test(seat.profile)
            : seat.profile === undefined) &&
          natural(seat.expires) &&
          typeof seat.token === "string" &&
          /^[a-f0-9]{64}$/.test(seat.token) &&
          (seat.replacement === undefined ||
            (typeof seat.replacement === "string" && /^[a-f0-9]{64}$/.test(seat.replacement))),
      ) &&
      acceptsState(record.state)
    );
  }
  function load(rows: Iterable<{ id?: unknown; data?: unknown }>) {
    for (const { id, data } of rows) {
      if (typeof id !== "string" || typeof data !== "string") throw new Error("Invalid room record.");
      const { version, progress } = readSave(data, gameId, fingerprint(id), valid);
      if (version !== 2) throw new Error("Expected a checksummed room checkpoint.");
      if (progress.roomId !== id) throw new Error("Invalid room ID.");
      if (progress.seats.some(seat => seat.expires <= Date.now())) {
        expired.push(id);
        continue;
      }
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
    if (!valid(record)) throw new Error("Game rejected room checkpoint.");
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
