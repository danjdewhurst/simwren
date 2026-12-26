import type { Game, PrivateGame } from "../game.ts";
import { serveAssets } from "./host.ts";
import { openPgRooms, type RoomClient } from "./pg-rooms.ts";
import { checkpointCodec, type Checkpoint, type RoomRecovery } from "./recovery.ts";
import { attachManagedRooms, type RoomOptions } from "./rooms.ts";
import { encodeSave, isSaveGameId, type SaveOptions } from "./saves.ts";
import { openSqliteRooms } from "./sqlite-rooms.ts";

type Options<State, Input, Progress> = Omit<
  RoomOptions<State, Input, Progress>,
  "saves" | "recovery" | "roster"
> & {
  database: { path: string } | { client: RoomClient };
  recovery: Omit<RoomRecovery<State>, "path">;
  saves: Omit<SaveOptions<State, Progress>, "store">;
};

/** Own one SQLite file or a dedicated PostgreSQL session until rooms.stop(). */
export async function createPersistentRoomHost<State, Input, View = State, Progress = unknown>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  files: Parameters<typeof serveAssets>[0],
  options: Options<State, Input, Progress>,
) {
  const { database, recovery, saves, ...ordinary } = options;
  const gameId = saves.gameId;
  if (!isSaveGameId(gameId)) throw new Error("Supply a save game ID.");
  const server = serveAssets(files, options.allowRequest);
  const limit = options.maxRooms ?? 32;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1024)
    throw new RangeError("Use maxRooms from 1 to 1024.");
  const codec = checkpointCodec(recovery, game.slots, limit, true);
  const db = "path" in database ? openSqliteRooms(database.path) : await openPgRooms(database.client);
  try {
    const { restored, expired } = codec.load(await db.load(limit));
    function rows(record: Checkpoint<State>) {
      return record.seats.map(({ profile: key, version }, slot) => {
        if (!key) throw new Error("A persistent seat needs a profile.");
        const value = saves.progress(record.state, slot);
        if (!saves.accepts(value)) throw new Error("Game rejected player progress.");
        return { key, text: encodeSave(gameId, key, value, version) };
      });
    }
    const owners = new Set<string>();
    for (const record of restored) {
      for (const { key, text } of rows(record)) {
        if (owners.has(key) || (await db.read(gameId, key)) !== text)
          throw new Error(
            "Room ownership or progress differs from the player save. Check the database and game revision.",
          );
        owners.add(key);
      }
    }
    for (const id of expired) await db.remove(id);
    const store = {
      read: (id: string, key: string) => db.read(id, key),
      async write() {
        throw new Error("Use a room transaction.");
      },
    };
    /** The save text that the last commit left for each seat of a room. This host is the only writer. */
    const stored = new Map<string, string[]>();
    const journal = {
      restored,
      async write(record: Checkpoint<State>) {
        const data = codec.encode(record);
        const current = rows(record);
        const last = stored.get(record.roomId);
        // Forget it during the commit, because a failure can leave either text.
        stored.delete(record.roomId);
        // The text names its profile, so equal text is the same save.
        const changed = current.filter(({ text }, slot) => text !== last?.[slot]);
        await db.commit(record.roomId, data, gameId, changed);
        stored.set(
          record.roomId,
          current.map(({ text }) => text),
        );
      },
      remove(id: string) {
        stored.delete(id);
        return db.remove(id);
      },
      close: () => db.close(),
    };
    return {
      server,
      ...attachManagedRooms(server, game, { ...ordinary, saves: { ...saves, store } }, journal),
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}
