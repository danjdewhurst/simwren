import { lstatSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isSaveGameId, maxSaveBytes, SaveError, type SaveStore } from "./saves.ts";

/** Use a file in a trusted directory. SQLite creates its journal beside the database. */
export function openPrivateDatabase(path: string) {
  const file = resolve(path);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) {
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  } else if (!info.isFile() || (process.platform !== "win32" && (info.mode & 0o077) !== 0)) {
    throw new Error("Use a private SQLite save file (mode 0600).");
  }
  // Avoid loading the experimental Node 24 module for hosts that do not use SQLite.
  const { DatabaseSync }: typeof import("node:sqlite") = createRequire(import.meta.url)("node:sqlite");
  return new DatabaseSync(file);
}

/** A save load can wait for one write and one read, so both must fit in the host's five-second limit. */
const lockedMs = 2000;

/** The primary SQLite result code. Node reports the extended code. */
function primaryCode(error: unknown) {
  return error instanceof Error && "errcode" in error ? Number(error.errcode) & 0xff : undefined;
}

/** Another process can lock the file for a moment. Try again without a pause in the matches. */
async function retryLocked<T>(work: () => T): Promise<T> {
  const deadline = performance.now() + lockedMs;
  for (;;) {
    try {
      return work();
    } catch (error) {
      // 5 is SQLITE_BUSY.
      if (primaryCode(error) !== 5 || performance.now() >= deadline) throw error;
    }
    await delay(50);
  }
}

/** An existing file opens without write access. Change the file and roll back, so the start fails instead. */
function checkWritable(database: ReturnType<typeof openPrivateDatabase>) {
  try {
    database.exec("BEGIN IMMEDIATE; CREATE TABLE simwren_write_check (x); ROLLBACK");
  } catch (cause) {
    if (database.isTransaction) database.exec("ROLLBACK");
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw Object.assign(
      new Error(
        `Cannot write player saves to SQLite: ${reason}. Check that the host can write the file and its folder.`,
        { cause },
      ),
      // 8 is SQLITE_READONLY. Use the code that a refused file write has.
      primaryCode(cause) === 8 ? { code: "EACCES" } : {},
    );
  }
}

/**
 * Open a SQLite database in an existing directory. Throw if the host cannot write to it.
 * Each write commits in one synchronous transaction. A read or write waits up to two seconds
 * while another process locks the file. Use one host per database because profile claims
 * belong to the host.
 */
export function createSqliteSaveStore(path: string): SaveStore & { close(): Promise<void> } {
  const database = openPrivateDatabase(path);
  try {
    // Block for a short lock only here. No match runs yet.
    database.exec(`PRAGMA busy_timeout = ${lockedMs}`);
    const saves = sqliteSaveStatements(database);
    checkWritable(database);
    database.exec("PRAGMA busy_timeout = 0");
    return {
      read(gameId, key) {
        return retryLocked(() => saves.read(gameId, key));
      },
      write(gameId, key, text) {
        return retryLocked(() => {
          if (!database.isOpen) throw new Error("The save store is closed.");
          // Take the full lock first, so a try against a locked file costs no disk flush.
          database.exec("BEGIN EXCLUSIVE");
          try {
            saves.write(gameId, key, text);
            database.exec("COMMIT");
          } catch (error) {
            if (database.isTransaction) database.exec("ROLLBACK");
            throw error;
          }
        });
      },
      async close() {
        if (database.isOpen) database.close();
      },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}

/** Both kinds of room storage keep the exclusive lock until the host closes the database. */
export function sqliteRoomStatements(database: ReturnType<typeof openPrivateDatabase>) {
  database.exec(`PRAGMA locking_mode=EXCLUSIVE;
    BEGIN EXCLUSIVE;
    CREATE TABLE IF NOT EXISTS simwren_rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    COMMIT;`);
  const load = database.prepare(
    "SELECT CASE WHEN length(CAST(id AS BLOB)) <= 36 THEN id END AS id, CASE WHEN length(CAST(data AS BLOB)) <= ? THEN data END AS data FROM simwren_rooms",
  );
  return {
    /** An oversized ID or record has the value null. */
    load: () => load.iterate(maxSaveBytes),
    put: database.prepare("INSERT OR REPLACE INTO simwren_rooms(id, data) VALUES (?, ?)"),
    remove: database.prepare("DELETE FROM simwren_rooms WHERE id = ?"),
  };
}

/** Keep all statements synchronous so a room can include saves in its transaction. */
export function sqliteSaveStatements(database: ReturnType<typeof openPrivateDatabase>) {
  function check(gameId: string, key: string) {
    if (!database.isOpen) throw new Error("The save store is closed.");
    if (!isSaveGameId(gameId)) throw new RangeError("Use a valid save game ID.");
    if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key))
      throw new RangeError("Use a 64-character hex profile ID as the save key.");
  }
  database.exec(`CREATE TABLE IF NOT EXISTS simwren_saves (
      game TEXT NOT NULL, profile TEXT NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY (game, profile)
    ) STRICT`);
  const read = database.prepare(
    "SELECT CASE WHEN length(data) <= ? THEN data END AS data FROM simwren_saves WHERE game = ? AND profile = ?",
  );
  const write = database.prepare(`INSERT INTO simwren_saves (game, profile, data) VALUES (?, ?, ?)
      ON CONFLICT (game, profile) DO UPDATE SET data = excluded.data`);
  return {
    read(gameId: string, key: string) {
      check(gameId, key);
      const row = read.get(maxSaveBytes, gameId, key);
      if (!row) return undefined;
      if (row.data === null) throw new SaveError("size", "Save exceeds 1 MiB.");
      if (!(row.data instanceof Uint8Array)) throw new SaveError("corrupt", "Invalid SQLite save data.");
      try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(row.data);
      } catch (cause) {
        throw new SaveError("corrupt", "Save is not UTF-8 text.", { cause });
      }
    },
    write(gameId: string, key: string, text: string) {
      check(gameId, key);
      if (Buffer.byteLength(text) > maxSaveBytes) throw new SaveError("size", "Save exceeds 1 MiB.");
      if (write.run(gameId, key, Buffer.from(text)).changes !== 1)
        throw new Error("Player save was not written.");
    },
  };
}
