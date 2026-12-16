import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { validateJson } from "../testing/trace.ts";

/** Saves larger than 1 MiB are refused on write and on read. */
export const maxSaveBytes = 1024 * 1024;

/**
 * Durable text storage for one game. A key is the 64-character lowercase hex profile ID.
 * `read` returns undefined when no save exists. `write` must replace the text atomically
 * and keep the previous text after a failure. Reject on any storage error.
 */
export interface SaveStore {
  read(key: string): Promise<string | undefined>;
  write(key: string, text: string): Promise<void>;
}

/**
 * Opt in to durable player progress. The host reads, validates and writes saves
 * outside the simulation. Every function except the store must be pure and repeatable.
 */
export interface SaveOptions<State, Progress> {
  store: SaveStore;
  /** Saves record this ID. A save for another game is unsupported. */
  gameId: string;
  /** Read one player's durable JSON progress from a state. Return the same value for the same state. */
  progress(state: State, slot: number): Progress;
  /** Check saved progress before restore. The host has already checked the save format and owner. */
  accepts(value: unknown): value is Progress;
  /** Return a fresh state with saved progress for one slot. Called once per new seat before the first step. */
  restore(state: State, slot: number, progress: Progress): State;
}

export type SaveErrorCode = "corrupt" | "unsupported" | "owner" | "progress" | "size";

/** A save that the host refuses to restore. The host leaves the stored text unchanged. */
export class SaveError extends Error {
  readonly code: SaveErrorCode;
  constructor(code: SaveErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SaveError";
    this.code = code;
  }
}

/** Version 1 holds one player's progress for one game. `profile` is the public profile ID, never the key. */
export interface SaveFile<Progress = unknown> {
  readonly format: "simwren-save";
  readonly version: 1;
  readonly gameId: string;
  readonly profile: string;
  readonly progress: Progress;
}

const keyPattern = /^[A-Za-z0-9_-]{43}$/;
const idPattern = /^[a-f0-9]{64}$/;

/** A profile key is a secret: 32 random bytes as unpadded base64url. */
export function isProfileKey(value: unknown): value is string {
  return typeof value === "string" && keyPattern.test(value);
}

export function createProfileKey() {
  return randomBytes(32).toString("base64url");
}

/** The store never sees the key. A save file name reveals only this one-way hash. */
export function profileId(key: string) {
  if (!isProfileKey(key)) throw new RangeError("Use a 43-character base64url profile key.");
  return createHash("sha256").update(key).digest("hex");
}

export function encodeSave(gameId: string, profile: string, progress: unknown) {
  if (!idPattern.test(profile)) throw new RangeError("Use a 64-character hex profile ID.");
  validateJson(progress, "$.progress");
  const save: SaveFile = { format: "simwren-save", version: 1, gameId, profile, progress };
  const text = JSON.stringify(save) + "\n";
  if (Buffer.byteLength(text) > maxSaveBytes) {
    throw new SaveError("size", "Saved progress exceeds 1 MiB. Store less data per player.");
  }
  return text;
}

/** Validate untrusted stored text for the expected game and owner. Throws SaveError. */
export function decodeSave<Progress>(
  text: string,
  gameId: string,
  profile: string,
  accepts: (value: unknown) => value is Progress,
): Progress {
  if (Buffer.byteLength(text) > maxSaveBytes) throw new SaveError("size", "Save exceeds 1 MiB.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new SaveError("corrupt", "Save is not valid JSON.", { cause });
  }
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new SaveError("corrupt", "Save is not a JSON object.");
  }
  const save = value as Record<string, unknown>;
  if (save.format !== "simwren-save") throw new SaveError("corrupt", "Save has no simwren-save format.");
  if (save.version !== 1) {
    throw new SaveError(
      "unsupported",
      `Unsupported save version ${JSON.stringify(save.version)}. Expected 1.`,
    );
  }
  const keys = Object.keys(save).sort().join();
  if (keys !== "format,gameId,profile,progress,version") {
    throw new SaveError("corrupt", "Save version 1 has missing or extra fields.");
  }
  if (save.gameId !== gameId) throw new SaveError("unsupported", "Save belongs to another game.");
  if (save.profile !== profile) throw new SaveError("owner", "Save belongs to another profile.");
  try {
    validateJson(save.progress, "$.progress");
  } catch (cause) {
    throw new SaveError("progress", "Saved progress is not plain JSON data.", { cause });
  }
  if (!accepts(save.progress)) throw new SaveError("progress", "The game rejected the saved progress.");
  return save.progress;
}

function code(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

/**
 * Store each save as `<directory>/<profile ID>.json`. Create a private directory
 * (Unix mode 0700) and private files (0600). Write a temporary file, flush it and
 * rename it over the previous save, so a failed or interrupted write keeps the last
 * complete save. Use one host process per directory.
 */
export function createLocalSaveStore(directory: string): SaveStore {
  const root = resolve(directory);
  let prepared: Promise<void> | undefined;
  async function prepare() {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const info = await lstat(root);
    if (
      !info.isDirectory() ||
      (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
    ) {
      throw new Error("Use a private save directory owned by the host user (mode 0700).");
    }
  }
  function ready() {
    prepared ??= prepare().catch(error => {
      prepared = undefined;
      throw error;
    });
    return prepared;
  }
  function path(key: string) {
    if (!idPattern.test(key)) throw new RangeError("Use a 64-character hex profile ID as the save key.");
    return join(root, key + ".json");
  }
  return {
    async read(key) {
      const file = path(key);
      await ready();
      let handle: Awaited<ReturnType<typeof open>>;
      try {
        handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      } catch (error) {
        if (code(error) === "ENOENT") return undefined;
        throw error;
      }
      try {
        const info = await handle.stat();
        if (!info.isFile()) throw new Error("Save path is not a regular file.");
        if (info.size > maxSaveBytes) throw new SaveError("size", "Save exceeds 1 MiB.");
        return await handle.readFile("utf8");
      } finally {
        await handle.close();
      }
    },
    async write(key, text) {
      const file = path(key);
      if (Buffer.byteLength(text) > maxSaveBytes) throw new RangeError("Save exceeds 1 MiB.");
      await ready();
      const temporary = join(root, `.${key}.${randomUUID()}.tmp`);
      try {
        const handle = await open(temporary, "wx", 0o600);
        try {
          await handle.writeFile(text, "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temporary, file);
      } catch (error) {
        await unlink(temporary).catch(() => {});
        throw error;
      }
      // Persist the rename where the platform allows directory sync.
      try {
        const handle = await open(root, constants.O_RDONLY);
        await handle.sync().finally(() => handle.close());
      } catch {
        // Some filesystems refuse fsync on a directory. The rename is already complete.
      }
    },
  };
}
