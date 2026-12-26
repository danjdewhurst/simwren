import { createPostgresSaveStore } from "./postgres.ts";
import type { RoomDatabase } from "./room-db.ts";
import { maxSaveBytes, type SaveStore } from "./saves.ts";

/** @internal The limit for each reply after startup. Tests shorten it. */
export const reply = { ms: 15_000 };

/** A dedicated, connected pg.Client in autocommit mode. Disable reconnect and client query timeouts. */
export interface RoomClient {
  query(sql: string, values?: string[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
  /** A pg.Pool cannot guarantee session affinity. */
  totalCount?: never;
}

// PostgreSQL session locks are reentrant on the same client.
const owners = new WeakSet<RoomClient>();
// The cast parses its input as an SQL identifier, so quote the raw name.
const lockKey = "hashtext('simwren_rooms'), quote_ident(current_schema)::regnamespace::oid::int";

/** Reserve the current schema until close(). The caller must end the client after use. */
export async function openPgRooms(client: RoomClient): Promise<RoomDatabase> {
  if ("totalCount" in client || owners.has(client)) throw new Error("Supply a dedicated PostgreSQL client.");
  owners.add(client);
  let started = false;
  let silent: Error | undefined;
  /** One lost reply must not hold every match and shutdown. The connection stays unusable after it. */
  async function query(sql: string, values?: string[]) {
    if (silent) throw silent;
    // Startup can scan or load large tables before any player waits.
    if (!started) return client.query(sql, values);
    let timer: NodeJS.Timeout | undefined;
    let unread: NodeJS.Immediate | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // After a stall, the reply can still be unread. Read the socket once before the decision.
        unread = setImmediate(() => {
          silent = new Error(
            `PostgreSQL did not answer within ${reply.ms} ms. End the client and restart the host.`,
          );
          console.error(silent.message);
          reject(silent);
        });
      }, reply.ms);
    });
    try {
      return await Promise.race([client.query(sql, values), timeout]);
    } finally {
      clearTimeout(timer);
      clearImmediate(unread);
    }
  }
  async function lock(acquire: boolean) {
    const fn = acquire ? "pg_try_advisory_lock" : "pg_advisory_unlock";
    const { rows } = await query(`SELECT ${fn}(${lockKey}) AS ok`);
    const [row] = rows;
    if (!row || typeof row !== "object" || !("ok" in row) || row.ok !== true)
      throw new Error(
        acquire
          ? "Cannot lock the PostgreSQL room schema. Check for another host."
          : "Cannot release the PostgreSQL room lock. End the client.",
      );
  }
  let profiles: SaveStore;
  try {
    await lock(true);
    try {
      profiles = await createPostgresSaveStore({ query });
      await query(
        `CREATE TABLE IF NOT EXISTS simwren_rooms (id text COLLATE "C" PRIMARY KEY, data text NOT NULL CHECK(octet_length(data)<=${maxSaveBytes}))`,
      );
    } catch (error) {
      await lock(false);
      throw error;
    }
  } catch (error) {
    owners.delete(client);
    throw error;
  }

  // Queue whole operations, so no other room can join a transaction or see uncommitted data.
  let tail = Promise.resolve();
  let closing: Promise<void> | undefined;
  let uncertain = false;
  function run<T>(operation: () => Promise<T>): Promise<T> {
    if (closing) return Promise.reject(new Error("PostgreSQL room database is closed."));
    const result = tail.then(() => {
      if (uncertain) throw new Error("PostgreSQL transaction outcome unknown. Restart with a fresh client.");
      return operation();
    });
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  // Only a lost BEGIN, COMMIT or ROLLBACK reply leaves the outcome unknown.
  function transaction(work: () => Promise<void>) {
    return run(async () => {
      uncertain = true;
      await query("BEGIN");
      try {
        await work();
      } catch (error) {
        await query("ROLLBACK");
        uncertain = false;
        throw error;
      }
      await query("COMMIT");
      uncertain = false;
    });
  }

  return {
    load: (limit = 1024) =>
      run(async () => {
        const { rows } = await query(
          "SELECT CASE WHEN octet_length(id)<=36 THEN id END AS id, CASE WHEN octet_length(data) <= $1 THEN data END AS data FROM simwren_rooms ORDER BY id LIMIT $2",
          [String(maxSaveBytes), String(limit + 1)],
        );
        if (rows.length > limit) throw new Error("Increase maxRooms to load all checkpoints.");
        started = true;
        return rows.map(row => {
          if (
            !row ||
            typeof row !== "object" ||
            !("id" in row) ||
            typeof row.id !== "string" ||
            !("data" in row) ||
            typeof row.data !== "string"
          )
            throw new Error("Invalid PostgreSQL room row. Check simwren_rooms.");
          return { id: row.id, data: row.data };
        });
      }),
    read: (gameId, key) => run(() => profiles.read(gameId, key)),
    commit: (id, data, gameId, saves) =>
      transaction(async () => {
        const result = await query(
          "INSERT INTO simwren_rooms (id, data) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data",
          [id, data],
        );
        if (result.rowCount !== 1)
          throw new Error("PostgreSQL did not save one room. Check the table and triggers.");
        for (const { key, text } of saves) await profiles.write(gameId, key, text);
      }),
    remove: id =>
      transaction(async () => {
        const result = await query("DELETE FROM simwren_rooms WHERE id = $1", [id]);
        if (result.rowCount !== 1) throw new Error("Room checkpoint was not removed.");
      }),
    close() {
      closing ??= tail.then(async () => {
        if (uncertain) await query("ROLLBACK");
        await lock(false);
        owners.delete(client);
      });
      return closing;
    },
  };
}
