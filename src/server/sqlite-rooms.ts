import type { RoomDatabase } from "./room-db.ts";
import { maxSaveBytes, SaveError } from "./saves.ts";
import { openPrivateDatabase, sqliteRoomStatements, sqliteSaveStatements } from "./sqlite.ts";

/** Retain the exclusive lock across transactions until the room host closes. */
export function openSqliteRooms(path: string): RoomDatabase {
  const db = openPrivateDatabase(path);
  try {
    const { load, put, remove } = sqliteRoomStatements(db);
    const profiles = sqliteSaveStatements(db);
    return {
      async load(limit = 1024) {
        const rooms = [];
        for (const { id, data } of load()) {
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
