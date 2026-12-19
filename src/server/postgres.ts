import { UnconfirmedWrite, isSaveGameId, maxSaveBytes, SaveError, type SaveStore } from "./saves.ts";

interface PostgresClient {
  query(sql: string, values?: string[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
}

function checkKey(gameId: string, key: string) {
  if (!isSaveGameId(gameId) || typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) {
    throw new RangeError("Use a valid game ID and a 64-character lowercase hex profile ID.");
  }
}

function checkText(text: unknown): asserts text is string {
  if (typeof text !== "string") throw new SaveError("corrupt", "Save is not text.");
  if (Buffer.byteLength(text) > maxSaveBytes) throw new SaveError("size", "Save exceeds 1 MiB.");
}

/**
 * Create simwren_saves in the current schema. Supply a pg Client or Pool in
 * autocommit mode. The caller owns it and must drain it after the host stops.
 * Use one writer per profile. Concurrent hosts can overwrite each other's progress.
 */
export async function createPostgresSaveStore(
  client: PostgresClient,
  options: { createTable?: boolean } = {},
): Promise<SaveStore> {
  // Text preserves the exact JSON used for the version 2 checksum.
  if (options.createTable !== false)
    await client.query(`CREATE TABLE IF NOT EXISTS simwren_saves (
    game_id text COLLATE "C" NOT NULL,
    profile_id text COLLATE "C" NOT NULL,
    revision bigserial NOT NULL,
    save_text text NOT NULL CHECK (octet_length(save_text) <= ${maxSaveBytes}),
    PRIMARY KEY (game_id, profile_id)
  )`);
  return {
    async read(gameId, key) {
      checkKey(gameId, key);
      const { rows } = await client.query(
        "SELECT save_text FROM simwren_saves WHERE game_id = $1 AND profile_id = $2",
        [gameId, key],
      );
      if (rows.length === 0) return undefined;
      const [row] = rows;
      if (rows.length !== 1 || !row || typeof row !== "object" || !("save_text" in row)) {
        throw new SaveError("corrupt", "Expected one PostgreSQL save row. Check the table and query client.");
      }
      checkText(row.save_text);
      return row.save_text;
    },
    async write(gameId, key, text) {
      checkKey(gameId, key);
      checkText(text);
      try {
        // Allocate before dispatch so a delayed query cannot overwrite a later retry.
        const { rows } = await client.query(
          "SELECT nextval(pg_get_serial_sequence('simwren_saves', 'revision'))::text AS revision",
        );
        const [row] = rows;
        if (
          !row ||
          typeof row !== "object" ||
          !("revision" in row) ||
          typeof row.revision !== "string" ||
          !/^[1-9][0-9]*$/.test(row.revision)
        )
          throw new Error("Expected a PostgreSQL save revision.");
        const { rowCount } = await client.query(
          `INSERT INTO simwren_saves (game_id, profile_id, save_text, revision) VALUES ($1, $2, $3, $4)
         ON CONFLICT (game_id, profile_id) DO UPDATE SET save_text = EXCLUDED.save_text, revision = EXCLUDED.revision
         WHERE simwren_saves.revision < EXCLUDED.revision`,
          [gameId, key, text, row.revision],
        );
        if (rowCount !== 1)
          throw new Error("PostgreSQL did not save one profile. Check the table and triggers.");
      } catch (cause) {
        throw new UnconfirmedWrite("PostgreSQL did not confirm the save. Check the connection and table.", {
          cause,
        });
      }
    },
  };
}
