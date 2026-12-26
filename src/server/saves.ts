import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  type FileHandle,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { validateJson } from "../testing/trace.ts";

/** A remote store may commit before a lost acknowledgement. */
export class UnconfirmedWrite extends Error {}

/** Saves larger than 1 MiB are refused on write and on read. */
export const maxSaveBytes = 1024 * 1024;

/**
 * Durable text storage. `gameId` is the game's save ID and `key` is the 64-character
 * lowercase hex profile ID. `read` returns undefined when no save exists. `write` must
 * replace the text atomically and keep the previous text after a failure. Reject on any
 * storage error. A lost remote reply can hide a commit, so the host then assumes that the
 * stored text is unknown and writes again. Reject with a SaveError to refuse a save for
 * good, for example above a size or profile limit. `rooms.stop()` calls the optional `close` after the final writes
 * finish or time out. `close` must wait for writes that still run, and a write must not
 * replace the text after `close` starts.
 */
export interface SaveStore {
  read(gameId: string, key: string): Promise<string | undefined>;
  write(gameId: string, key: string, text: string): Promise<void>;
  close?(): Promise<void>;
}

/**
 * Opt in to durable player progress. The host reads, validates and writes saves
 * outside the simulation. Every function except the store must be pure and repeatable.
 */
export interface SaveOptions<State, Progress> {
  store: SaveStore;
  /** Saves record this ID, and the local store uses it as a folder name. Use 1–64 letters, digits, dots, hyphens or underscores. */
  gameId: string;
  /** Read one player's durable JSON progress from a state. Return the same value for the same state. */
  progress(state: State, slot: number): Progress;
  /**
   * Check saved progress before restore. The host has already checked the save format and owner.
   * Accept every older progress shape that the game wrote, and convert it in restore.
   * The host never overwrites a rejected save, so a rejection freezes that profile.
   * The host also checks each value from progress and never writes one that this rejects.
   */
  accepts(value: unknown): value is Progress;
  /** Return a fresh state with saved progress for one slot. Called once per new seat before the first step. */
  restore(state: State, slot: number, progress: Progress): State;
}

export type SaveErrorCode = "corrupt" | "unsupported" | "owner" | "progress" | "size" | "limit";

/** A save that the host refuses to restore or write. The host leaves the stored text unchanged. */
export class SaveError extends Error {
  readonly code: SaveErrorCode;
  constructor(code: SaveErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SaveError";
    this.code = code;
  }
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

function checksum(gameId: string, profile: string, progress: unknown) {
  return createHash("sha256")
    .update(JSON.stringify([gameId, profile, progress]))
    .digest("hex");
}

export function encodeSave(gameId: string, profile: string, progress: unknown, version: 1 | 2 = 1) {
  if (!idPattern.test(profile)) throw new RangeError("Use a 64-character hex profile ID.");
  validateJson(progress, "$.progress");
  const save = {
    format: "simwren-save",
    version,
    gameId,
    profile,
    progress,
    sha256: version === 2 ? checksum(gameId, profile, progress) : undefined,
  };
  const text = JSON.stringify(save) + "\n";
  if (Buffer.byteLength(text) > maxSaveBytes) {
    throw new SaveError("size", "Saved progress exceeds 1 MiB. Store less data per player.");
  }
  return text;
}

/** Validate untrusted stored text for the expected game and owner. Throws SaveError. */
export function readSave<Progress>(
  text: string,
  gameId: string,
  profile: string,
  accepts: (value: unknown) => value is Progress,
) {
  if (typeof text !== "string") throw new SaveError("corrupt", "Save is not text.");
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
  const version = save.version;
  if (version !== 1 && version !== 2) {
    throw new SaveError("unsupported", "Unsupported save version. Expected 1 or 2.");
  }
  const fields = ["format", "version", "gameId", "profile", "progress"];
  if (version === 2) fields.push("sha256");
  if (Object.keys(save).length !== fields.length || fields.some(field => !Object.hasOwn(save, field))) {
    throw new SaveError("corrupt", `Save version ${version} has missing or extra fields.`);
  }
  if (save.gameId !== gameId) throw new SaveError("unsupported", "Save belongs to another game.");
  if (save.profile !== profile) throw new SaveError("owner", "Save belongs to another profile.");
  try {
    validateJson(save.progress, "$.progress");
  } catch (cause) {
    throw new SaveError("progress", "Saved progress is not plain JSON data.", { cause });
  }
  if (version === 2 && save.sha256 !== checksum(gameId, profile, save.progress)) {
    throw new SaveError("corrupt", "Save checksum mismatch. Recover from a backup.");
  }
  checkProgress(save.progress, accepts);
  return { version, progress: save.progress as Progress } as const;
}

/** Read the progress in a text that encodeSave() has just returned. JSON can change it, for example its prototype. */
export function savedProgress(text: string) {
  return (JSON.parse(text) as { progress: unknown }).progress;
}

/** Ask the game to check plain JSON progress. Throws SaveError. */
export function checkProgress(progress: unknown, accepts: (value: unknown) => boolean) {
  let accepted: boolean;
  try {
    accepted = accepts(progress);
  } catch (cause) {
    throw new SaveError("progress", `accepts() failed on the saved progress: ${cause}`, { cause });
  }
  if (!accepted) throw new SaveError("progress", "The game rejected the saved progress.");
}

export function decodeSave<Progress>(
  text: string,
  gameId: string,
  profile: string,
  accepts: (value: unknown) => value is Progress,
): Progress {
  return readSave(text, gameId, profile, accepts).progress;
}

/** With exclusive access to the store, upgrade one profile atomically. The caller closes the store. */
export async function upgradeSave<Progress>(
  { store, gameId, accepts }: Pick<SaveOptions<unknown, Progress>, "store" | "gameId" | "accepts">,
  profile: string,
  target: 2,
): Promise<"upgraded" | "unchanged"> {
  if (target !== 2) throw new SaveError("unsupported", "Only upgrades to save version 2 are supported.");
  if (!isSaveGameId(gameId) || typeof profile !== "string" || !idPattern.test(profile)) {
    throw new RangeError("Use a valid game ID and a 64-character lowercase hex profile ID.");
  }
  const source = await store.read(gameId, profile);
  if (source === undefined) throw new SaveError("corrupt", "Save not found. Check the game and profile IDs.");
  const save = readSave(source, gameId, profile, accepts);
  if (save.version === target) return "unchanged";
  const result = encodeSave(gameId, profile, save.progress, target);
  readSave(result, gameId, profile, accepts);
  await store.write(gameId, profile, result);
  return "upgraded";
}

function code(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

/** Profile IDs are lowercase hex. Game IDs name one folder each. */
const gamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A game ID that is safe as one folder name: 1–64 letters, digits, dots, hyphens or underscores. */
export function isSaveGameId(value: unknown): value is string {
  return typeof value === "string" && gamePattern.test(value);
}

export interface LocalSaveOptions {
  /** Refuse a new profile when the directory already holds this many saves. Default 10000. */
  maxProfiles?: number;
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Only ESRCH proves that the process no longer exists.
    return code(error) !== "ESRCH";
  }
}

async function privateDirectory(path: string, create: boolean) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(path);
  } catch (error) {
    if (!create && code(error) === "ENOENT") return false;
    throw error;
  }
  if (
    !info.isDirectory() ||
    (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  ) {
    throw new Error("Use a private save directory owned by the host user (mode 0700).");
  }
  return true;
}

/** @internal Only the built-in local store can use a managed publishing volume. */
const localRoots = new WeakMap<SaveStore, string>();

export function publishedSaves<State, Progress>(options: SaveOptions<State, Progress>) {
  const { store, gameId } = options;
  const accepts = (value: unknown): value is Progress => options.accepts(value);
  const root = localRoots.get(store);
  if (root !== resolve("data")) return;
  return async () => {
    // Use the normal bounded reader and the candidate's predicate for every retained profile.
    for (const folder of await readdir(root, { withFileTypes: true })) {
      if (folder.isFile() && folder.name.startsWith(".lock")) continue;
      if (!folder.isDirectory() || folder.name !== gameId) throw new Error("Unexpected save directory.");
      for (const file of await readdir(join(root, gameId), { withFileTypes: true })) {
        if (!file.isFile()) throw new Error("Unexpected save entry.");
        if (/^\.[a-f0-9]{64}\.[a-f0-9-]+\.tmp$/.test(file.name)) continue;
        if (!/^[a-f0-9]{64}\.json$/.test(file.name)) throw new Error("Unexpected save file.");
        const id = file.name.slice(0, 64);
        const text = await store.read(gameId, id);
        if (text === undefined) throw new Error("Missing save.");
        readSave(text, gameId, id, accepts);
      }
    }
  };
}

/**
 * Store each save as `<directory>/<gameId>/<profile ID>.json`. Create private directories
 * (Unix mode 0700) and private files (0600). Write a temporary file, flush it and rename it
 * over the previous save, so a failed or interrupted write keeps the last complete save.
 * The first read or write takes `<directory>/.lock`, so a second host process cannot share
 * the directory. `close()` stops writes before their rename, waits for them to end and
 * then releases the lock.
 */
export function createLocalSaveStore(
  directory: string,
  options: LocalSaveOptions = {},
): SaveStore & { close(): Promise<void> } {
  const root = resolve(directory);
  const lock = join(root, ".lock");
  const maxProfiles = options.maxProfiles ?? 10_000;
  if (!Number.isSafeInteger(maxProfiles) || maxProfiles < 1) {
    throw new RangeError("Use a positive integer for maxProfiles.");
  }
  let prepared: Promise<void> | undefined;
  let locked = false;
  let closed = false;
  let closing: Promise<void> | undefined;
  /** Saves on disk at the last count, plus the new ones since then. */
  let profiles = 0;
  /** New profiles that are not on disk yet. */
  let reserved = 0;
  /** New profiles written by this store. */
  let added = 0;
  /** Replacements in progress. Each restores its file if an operator removes it before the rename. */
  const replacing = new Set<{ file: string }>();
  /** The files that the running count must include, even if it finds them removed. */
  let kept: Set<string> | undefined;
  let counting: Promise<void> | undefined;
  let countedAt = Number.NEGATIVE_INFINITY;
  /** Finished recounts. */
  let counts = 0;
  /** Writes that still run. close() waits for them before it releases the lock. */
  const running = new Set<Promise<void>>();
  /** Only a confirmed dead owner permits replacement. */
  async function stale(handle: FileHandle) {
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile() || info.size > 32n) return;
      const buffer = Buffer.alloc(32);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (BigInt(bytesRead) !== info.size) return;
      const text = buffer.toString("utf8", 0, bytesRead);
      if (!/^[1-9]\d*\n?$/.test(text)) return;
      const owner = Number(text);
      if (Number.isSafeInteger(owner) && !alive(owner)) return info;
    } catch {
      // A lock that this process cannot read may still be in use.
    }
  }

  async function claim(temporary: string, depth = 0, retries = 2): Promise<boolean> {
    if (depth > 16)
      throw new Error(
        "Too many stale save guards. Stop all hosts and inspect .lock files before manual recovery.",
      );
    const target = depth === 0 ? lock : `${lock}.${depth}`;
    try {
      // Publish a complete PID without replacing an existing owner.
      await link(temporary, target);
      return true;
    } catch (error) {
      if (code(error) !== "EEXIST") throw error;
    }

    // Keep the descriptor open through the comparison to prevent inode reuse.
    let handle: FileHandle;
    try {
      handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      // A clean shutdown can remove the lock between link and open.
      if (code(error) === "ENOENT" && retries > 0) return claim(temporary, depth, retries - 1);
      return false;
    }
    try {
      const ended = await stale(handle);
      if (!ended) return false;
      // Serialize replacement with a second lock. A crash can leave that lock
      // behind too, so recover it by the same rule at the next depth.
      const guard = `${lock}.${depth + 1}`;
      if (!(await claim(temporary, depth + 1))) return false;
      let replaced = false;
      try {
        const current = await lstat(target, { bigint: true }).catch(() => undefined);
        if (current?.dev !== ended.dev || current.ino !== ended.ino) return false;
        // Consume the guard atomically. Never leave a gap or unlink a new guard.
        await rename(guard, target);
        replaced = true;
        return true;
      } finally {
        if (!replaced) await unlink(guard).catch(() => {});
      }
    } finally {
      await handle.close().catch(() => {});
    }
  }

  async function take() {
    const temporary = join(root, `.lock.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
      locked = await claim(temporary);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    if (!locked)
      throw new Error("Another host process uses this save directory. Stop it or choose another directory.");
  }
  async function prepare() {
    if (closed) throw new Error("The save store is closed.");
    await privateDirectory(root, true);
    await take();
    try {
      profiles = await count();
    } catch (error) {
      await release();
      throw error;
    }
  }
  async function count(files = new Set<string>()) {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !gamePattern.test(entry.name)) continue;
      for (const name of await readdir(join(root, entry.name))) {
        if (/^[a-f0-9]{64}\.json$/.test(name)) files.add(join(root, entry.name, name));
      }
    }
    return files.size;
  }
  /**
   * An operator can remove saves while the host runs. Parallel new profiles share one count.
   * Clients choose their own keys, so count at most once a second.
   */
  async function recount() {
    if (counting) return counting;
    if (performance.now() - countedAt < 1000) return;
    const before = added;
    kept = new Set([...replacing].map(({ file }) => file));
    counting = count(kept)
      .then(total => {
        // The count can miss a save that finished during it. A save counted twice only makes the limit stricter.
        profiles = total + added - before;
      })
      .finally(() => {
        counting = kept = undefined;
        countedAt = performance.now();
        counts++;
      });
    return counting;
  }
  async function release() {
    if (!locked) return;
    locked = false;
    await unlink(lock).catch(() => {});
  }
  function ready() {
    if (closed) return Promise.reject(new Error("The save store is closed."));
    prepared ??= prepare().catch(error => {
      prepared = undefined;
      throw error;
    });
    return prepared;
  }
  function path(gameId: string, key: string) {
    if (!gamePattern.test(gameId))
      throw new RangeError("Use a game ID of letters, digits, dots, hyphens or underscores.");
    if (!idPattern.test(key)) throw new RangeError("Use a 64-character hex profile ID as the save key.");
    return { folder: join(root, gameId), file: join(root, gameId, key + ".json") };
  }
  const store: SaveStore & { close(): Promise<void> } = {
    async read(gameId, key) {
      const { folder, file } = path(gameId, key);
      await ready();
      if (!(await privateDirectory(folder, false))) return undefined;
      let handle: Awaited<ReturnType<typeof open>>;
      try {
        // Do not wait for a writer on a FIFO. Check the same descriptor before the read.
        handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (error) {
        if (code(error) === "ENOENT") return undefined;
        throw error;
      }
      try {
        if (!(await handle.stat()).isFile()) throw new Error("Save path is not a regular file.");
        // Read one byte past the limit, so a file that grows during the read still fails.
        const buffer = Buffer.alloc(maxSaveBytes + 1);
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
          if (!bytesRead) break;
          length += bytesRead;
        }
        if (length > maxSaveBytes) throw new SaveError("size", "Save exceeds 1 MiB.");
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
        } catch (cause) {
          throw new SaveError("corrupt", "Save is not UTF-8 text.", { cause });
        }
      } finally {
        await handle.close();
      }
    },
    write(gameId, key, text) {
      const task = save(gameId, key, text);
      running.add(task);
      void task.then(
        () => running.delete(task),
        () => running.delete(task),
      );
      return task;
    },
    close() {
      closed = true;
      closing ??= (async () => {
        await prepared?.catch(() => {});
        // Keep the lock until every write ends, so no other store can write first.
        while (running.size) await Promise.allSettled(running);
        await release();
      })();
      return closing;
    },
  };
  localRoots.set(store, root);
  return store;
  async function save(gameId: string, key: string, text: string) {
    const { folder, file } = path(gameId, key);
    if (Buffer.byteLength(text) > maxSaveBytes) throw new RangeError("Save exceeds 1 MiB.");
    await ready();
    await privateDirectory(folder, true);
    let created: boolean;
    let before: number;
    do {
      // A recount that finished during this check can have given away the place of a removed save.
      before = counts;
      created = await lstat(file).then(
        () => false,
        error => {
          if (code(error) === "ENOENT") return true;
          throw error;
        },
      );
    } while (!created && before !== counts);
    const replacement = { file };
    if (created) {
      if (profiles + reserved >= maxProfiles) await recount();
      if (profiles + reserved >= maxProfiles) {
        throw new SaveError(
          "limit",
          `The save directory holds ${maxProfiles} profiles. Remove old saves or raise maxProfiles.`,
        );
      }
      // Reserve the place before the write, so parallel new profiles cannot pass the limit.
      reserved++;
    } else {
      replacing.add(replacement);
      kept?.add(file);
    }
    const temporary = join(folder, `.${key}.${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(text, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Never replace a save after close() starts. The next host may write newer progress.
      if (closed) throw new Error("The save store closed before the write finished.");
      await rename(temporary, file);
      if (created) {
        profiles++;
        added++;
      }
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    } finally {
      if (created) reserved--;
      else replacing.delete(replacement);
    }
    // Persist the rename where the platform allows directory sync.
    try {
      const handle = await open(folder, constants.O_RDONLY);
      await handle.sync().finally(() => handle.close());
    } catch {
      // Some filesystems refuse fsync on a directory. The rename is already complete.
    }
  }
}
