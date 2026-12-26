import { lstatSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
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

/**
 * Open a SQLite database in an existing directory. Each write commits in one synchronous
 * statement. Use one host per database because profile claims belong to the host.
 */
export function createSqliteSaveStore(path: string): SaveStore & { close(): Promise<void> } {
  const database = openPrivateDatabase(path);
  try {
    const saves = sqliteSaveStatements(database);
    return {
      async read(gameId, key) {
        return saves.read(gameId, key);
      },
      async write(gameId, key, text) {
        saves.write(gameId, key, text);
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
