import type { RoomDatabase } from "./room-db.ts";
import { maxSaveBytes, SaveError } from "./saves.ts";
import { openPrivateDatabase, sqliteSaveStatements } from "./sqlite.ts";

/** Retain the exclusive lock across transactions until the room host closes. */
export function openSqliteRooms(path: string): RoomDatabase {
  const db = openPrivateDatabase(path);
  try {
    db.exec(`PRAGMA locking_mode=EXCLUSIVE;
      BEGIN EXCLUSIVE;
      CREATE TABLE IF NOT EXISTS simwren_rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL);`);
    const profiles = sqliteSaveStatements(db);
    db.exec("COMMIT");
    const load = db.prepare(
      "SELECT CASE WHEN length(CAST(id AS BLOB)) <= 36 THEN id END AS id, CASE WHEN length(CAST(data AS BLOB)) <= ? THEN data END AS data FROM simwren_rooms",
    );
    const remove = db.prepare("DELETE FROM simwren_rooms WHERE id = ?");
    const put = db.prepare("INSERT OR REPLACE INTO simwren_rooms(id, data) VALUES (?, ?)");
    return {
      async load(limit = 1024) {
        const rooms = [];
        for (const { id, data } of load.iterate(maxSaveBytes)) {
          if (typeof id !== "string" || typeof data !== "string") throw new Error("Invalid room record.");
          if (rooms.length >= limit) throw new Error("Increase maxRooms to load all checkpoints.");
          rooms.push({ id, data });
        }
        return rooms;
      },
      async read(gameId, key) {
        return profiles.read(gameId, key);
      },
      async commit(id, data, gameId, saves) {
        if (Buffer.byteLength(data) > maxSaveBytes)
          throw new SaveError("size", "Room checkpoint exceeds 1 MiB.");
        db.exec("BEGIN");
        try {
          if (put.run(id, data).changes !== 1) throw new Error("Room checkpoint was not written.");
          for (const { key, text } of saves) profiles.write(gameId, key, text);
          db.exec("COMMIT");
        } catch (error) {
          if (db.isTransaction) db.exec("ROLLBACK");
          throw error;
        }
      },
      async remove(id) {
        if (remove.run(id).changes !== 1) throw new Error("Room checkpoint was not removed.");
      },
      async close() {
        if (db.isOpen) db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
