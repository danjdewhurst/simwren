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

function sqlState(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

// Text preserves the exact JSON used for the version 2 checksum.
const createTable = `CREATE TABLE IF NOT EXISTS simwren_saves (
    game_id text COLLATE "C" NOT NULL,
    profile_id text COLLATE "C" NOT NULL,
    revision bigserial NOT NULL,
    save_text text NOT NULL CHECK (octet_length(save_text) <= ${maxSaveBytes}),
    PRIMARY KEY (game_id, profile_id)
  )`;

// A table copy or filtered restore can leave the sequence behind its rows. Each write would then
// lose to the stored revision. Never lower the sequence, because other hosts can share the table.
// Reserve a revision to learn the position, as a write does. pg_sequences hides it from some roles.
// Lock out other hosts between that check and setval, or a slow one could undo the revisions of a faster one.
// CASE takes the lock before nextval. The lock ends with the statement.
const raiseSequence = `SELECT setval(name, newest)
  FROM (SELECT pg_get_serial_sequence('simwren_saves', 'revision') AS name, max(revision) AS newest FROM simwren_saves) AS saves
  WHERE CASE WHEN pg_advisory_xact_lock(hashtextextended(name, 0)) IS NOT NULL THEN newest > nextval(name) END`;

/**
 * Create simwren_saves in the current schema. Supply a pg Client or Pool in
 * autocommit mode. The caller owns it and must drain it after the host stops.
 * Use one writer per profile. Concurrent hosts can overwrite each other's progress.
 */
export async function createPostgresSaveStore(
  client: PostgresClient,
  options: { createTable?: boolean } = {},
): Promise<SaveStore> {
  let raised = false;
  /** Raise the sequence until one check succeeds. Writes never share a pending check, because it may get no answer. */
  async function raise() {
    if (raised) return;
    try {
      await client.query(raiseSequence);
    } catch (cause) {
      if (sqlState(cause) !== "42501") throw cause;
      throw new Error(
        "The sequence simwren_saves_revision_seq is behind the revisions in simwren_saves, or the role cannot read the table or use the sequence. After a table restore, run setval on the sequence with max(revision) as its owner, or grant the role SELECT on the table and UPDATE on the sequence.",
        { cause },
      );
    }
    raised = true;
  }
  // Without table creation, the host can start before the database answers. The first write then raises the sequence.
  if (options.createTable !== false) {
    try {
      await client.query(createTable);
    } catch (error) {
      // IF NOT EXISTS does not cover a table that another host creates at the same moment.
      if (!["23505", "42P07", "42710"].includes(String(sqlState(error)))) throw error;
      await client.query(createTable);
    }
    await raise();
  }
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
        await raise();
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
