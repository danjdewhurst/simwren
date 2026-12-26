import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assetListFile } from "../server/assets.ts";
import type { ClientModules } from "../server/client-files.ts";
import type { Project } from "../project.ts";
import type { Trace } from "../testing/trace.ts";
import type { BuildStatus, createDevTools } from "./server.ts";
import { compile, describeBuildFailure } from "./build.ts";
import type { ClientImports } from "./imports.ts";
import type { Lag } from "./lag.ts";
import {
  errorCode,
  isBuildInput,
  isTypeScript,
  projectFiles,
  typescriptFiles,
  watchProject,
} from "./watch.ts";

/** Replace the project root with ".". Leave a sibling such as "../wren-shared", which also starts with "../wren". */
function hideRoot(text: string, root: string) {
  const hide = (match: string, at: number) =>
    /[\\/]$/.test(match) ||
    !/^\.?[\p{L}\p{N}_%~+@-]/u.test(text.slice(at + match.length, at + match.length + 4))
      ? "."
      : match;
  const url = pathToFileURL(root).href;
  text = text.replaceAll(url, hide);
  return text.replaceAll(root, hide);
}

/** Replace the project root in a message with ".", so pages and logs show relative paths. */
export function localPaths(text: string, root = resolve(".")) {
  return hideRoot(text.replaceAll(/\?simwren-import=\d+/g, ""), root);
}

/** Read text from a value that project code threw. Its getters and toString can throw too. */
function thrownText(read: () => unknown) {
  try {
    return String(read());
  } catch {
    return;
  }
}

const cut = (text: string) => (text.length > 2000 ? `${text.slice(0, 2000)}...` : text);

/** The project path of the TypeScript file behind an import of a compiled name, such as "./deck.js" or "./deck". */
function sourceOf(error: Error, root: string) {
  try {
    if (errorCode(error) !== "ERR_MODULE_NOT_FOUND") return;
    const missing = fileURLToPath(String((error as { url?: unknown }).url));
    if (!["", ".js"].includes(extname(missing))) return;
    const source = missing.replace(/\.js$/, "") + ".ts";
    const path = relative(root, source);
    // Say nothing about a file outside the project or a name that would break the line.
    if (isAbsolute(path) || /^\.\.([\\/]|$)|(^|[\\/])node_modules[\\/]|\p{C}/u.test(path)) return;
    return statSync(source).isFile() ? path.replaceAll(sep, "/") : undefined;
  } catch {
    return;
  }
}

/** Whether a stack line names a project file. The SDK can throw too, but its frames are in node_modules. */
function inProject(line: string, root: string) {
  const local = hideRoot(line, root);
  return local !== line && !/[\\/]node_modules[\\/]/.test(local);
}

/** The first project frame of an error. A long message comes before the frames, so read the end of the stack. */
function projectFrame(error: Error, root: string) {
  const stack = thrownText(() => error.stack) ?? "";
  return stack
    .slice(-20_000)
    .split("\n")
    .find(line => /^\s+at /.test(line) && inProject(line, root));
}

/**
 * The import key of the project copy that threw an error, or undefined if no frame names a project
 * file. It is 0 without a key: in a file of the first import and in each CommonJS file.
 */
function throwingCopy(thrown: unknown) {
  if (thrownText(() => thrown instanceof Error) !== "true") return;
  const frame = projectFrame(thrown as Error, resolve("."));
  return frame && Number(/simwren-import=(\d+)/.exec(frame)?.[1] ?? 0);
}

/** The message and first project stack frame of an import error, for stderr only. */
export function errorDetail(thrown: unknown, root = resolve(".")) {
  const unknown = "The project threw a value without text.";
  // A proxy can also throw from instanceof.
  if (thrownText(() => thrown instanceof Error) !== "true")
    return localPaths(cut(thrownText(() => thrown) ?? unknown), root);
  const error = thrown as Error;
  const name = thrownText(() => error.name) ?? "Error";
  const message = thrownText(() => error.message) ?? unknown;
  const lines = [cut(`${name}: ${cut(message).split("\n").slice(0, 6).join("\n")}`)];
  const url = pathToFileURL(root).href;
  const stack = thrownText(() => error.stack) ?? "";
  const [first = ""] = stack.slice(0, 2000).split("\n");
  // For syntax that Node cannot strip, such as an enum, the stack starts with the file and line.
  if ((first.startsWith(url) || first.startsWith(root)) && /:\d+$/.test(first) && inProject(first, root))
    lines.push(`at ${first}`);
  else {
    const frame = projectFrame(error, root);
    if (frame) lines.push(cut(frame.trim()));
  }
  // The compiler accepts "./deck.js" and even suggests it, but Node finds only the source.
  const source = sourceOf(error, root);
  const hint = source ? `\nEnd the import with .ts. Node runs ./${source} directly.` : "";
  return localPaths(lines.join("\n"), root) + hint;
}

type Failure = Exclude<BuildStatus, { ok: true }>;

export interface WatchOptions {
  /** Import a fresh copy of the project. Each call passes a new key above 1. */
  load(key: number): Promise<Project>;
  /** Replay a trace with the current project and return the JSON of `simwren replay`. */
  replay(project: Project, trace: Trace): Promise<Record<string, unknown>>;
  /** Describe an error from project import or host creation. */
  describe(error: unknown): Failure;
  /** Report each reload and failure. `diagnostics` holds compiler or import details for stderr. */
  report(
    event: { ok: true; generation: number; client: ClientImports } | (Failure & { diagnostics?: string }),
  ): void;
  /** The files that the first build read. Later builds replace them. */
  inputs?: readonly string[];
  /** When the first build started, as `Date.now()`. A file saved since then starts another build. */
  startedAt?: number;
  /** The files that the first build wrote. Changes to them never rebuild. */
  emitted?: readonly string[];
  /** The game modules that the first build of the client imports. Later builds replace them. */
  client?: ClientModules;
  /** Add the overlay to the page. Default true. */
  overlay?: boolean;
  /** Let the project's bots play the seats without a browser. Default false. */
  bots?: boolean;
  /** Delay the messages of each player. Default none. */
  lag?: Lag;
  /** Continue the match after a reload. Needs the overlay, because its scripts name each tab. Default false. */
  keepMatch?: boolean;
  /** Print what a reload did to the match. `diagnostics` holds an error of the rules. */
  matchChanged?(text: string, diagnostics?: string): void;
  /** @internal Test hook. A kept match waits this long for its players. */
  keepWaitMs?: number;
  /** Rebuild after saved edits. Default true. */
  watch?: boolean;
  /** Give up on an import that does not settle. Default 10 seconds. */
  loadTimeoutMs?: number;
  /** @internal Test hook. Runs after a successful compile, before the import. */
  compiled?(): void | Promise<void>;
}

class LoadTimeout extends Error {}

/** A stat signature of each file, so a build can tell whether its sources changed under it. */
function signatures(files: Iterable<string>) {
  const result = new Map<string, string>();
  for (const file of files) {
    try {
      const stats = statSync(file, { throwIfNoEntry: false });
      result.set(
        file,
        !stats
          ? "none"
          : stats.isDirectory()
            ? `directory:${stats.ino}`
            : `${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.mode}`,
      );
    } catch {
      result.set(file, "unreadable");
    }
  }
  return result;
}

/** Whether a file was saved, replaced or removed since a time. A rename changes only the ctime. */
function savedSince(file: string, time: number) {
  try {
    const stats = statSync(file, { throwIfNoEntry: false });
    return !stats || stats.ctimeMs >= time;
  } catch {
    return false;
  }
}

/**
 * The files that `assets.json` names, as absolute paths. A missing or invalid file still counts, so
 * its return or fix rebuilds. The room checks the list itself.
 */
function declaredAssets() {
  try {
    const list: unknown = JSON.parse(readFileSync(assetListFile, "utf8"));
    const assets = (list as { assets?: unknown } | null)?.assets;
    if (!Array.isArray(assets)) return [];
    return assets.flatMap((asset: { file?: unknown } | null) =>
      typeof asset?.file === "string" ? [resolve(asset.file)] : [],
    );
  } catch {
    return [];
  }
}

/** The path itself and its name on disk, which differs below a directory link or in letter case. */
function withRealPath(file: string) {
  try {
    return [file, realpathSync.native(file)];
  } catch {
    return [file];
  }
}

/** Give up after this many builds in a row whose inputs changed before they could run. */
export const maxStaleBuilds = 5;
/** Then build once more after the inputs stay unchanged for this long, because the last save has no build. */
const quietMs = 1000;
/** Wait this long for more changes before a build. */
const debounceMs = 100;
/** Compare the inputs this long after the watcher starts, because macOS can lose the first events. */
const startChecksMs = [200, 2000];

function keepsRunning(status: Failure): Failure {
  return { ...status, nextStep: `${status.nextStep} The last successful build keeps running.` };
}

/** Clear advice for the watcher errors that a developer can fix. */
function watchFailure(error: unknown): Failure {
  const code = errorCode(error);
  const nextStep =
    code === "ENOSPC"
      ? "Raise fs.inotify.max_user_watches or stop other file watchers, then restart dev."
      : code === "EMFILE"
        ? "Raise the open file limit or stop other file watchers, then restart dev."
        : "Check the project directory permissions, then restart dev.";
  return {
    ok: false,
    code: "watch",
    reason: "Cannot watch the project for changes. Saved edits do not rebuild.",
    nextStep,
  };
}

/** It stays after a stop, because timers of the project can throw until the process exits. The next host replaces it. */
let errorHandler: ((error: unknown) => void) | undefined;

/** Own the watcher, debounce timer and current build. Only publish a checked, fresh project. */
export function startReload(
  options: WatchOptions,
  devtools: ReturnType<typeof createDevTools>,
  current: () => Project,
  readClient: (emitted: readonly string[]) => Promise<ClientImports>,
  /** Swap the room. The result runs after the report of the reload. */
  replace: (next: Project, generation: number, client: ClientModules) => () => void,
  /**
   * Project code threw outside a game callback, for example in a timer. `running` is false if the
   * code can belong to another copy than the one that the room runs.
   */
  threw: (error: unknown, running: boolean) => void,
) {
  const controller = new AbortController();
  let compiler: ReturnType<typeof compile> | undefined;
  let cancelLoad: ((error: unknown) => void) | undefined;
  const loadTimeoutMs = options.loadTimeoutMs ?? 10000;
  let generation = 1;
  let attempt = 1;
  let imports = 1;
  /** The import key of the project copy that the room runs. */
  let running = 1;
  /** The first error that the project threw during its load without failing the import. */
  let loading: { thrown?: { error: unknown } } | undefined;
  let closed = false;
  let sources = options.inputs ?? [];
  let emitted = new Set(options.emitted ?? []);
  let inputs = new Set<string>();
  /** Join the compiler inputs and the declared assets, which tsc does not read. The watcher reports real paths. */
  const refreshInputs = () => {
    inputs = new Set([...sources, ...declaredAssets()].flatMap(withRealPath));
  };
  refreshInputs();
  const buildInputs = () => [...inputs, ...projectFiles.map(file => resolve(file))];
  /** What the last build started from. An event for a file that is still the same arrived late or twice. */
  let known = signatures(buildInputs());
  /** TypeScript files that existed before the last successful build and that tsc did not read. */
  const unread = new Set<string>();
  /** Paths that changed during a build without a reason to rebuild. The build can fail because of them. */
  const missed = new Map<string, string>();
  const nameOf = (path: string) => relative(".", resolve(path)).split(sep).join("/");
  /** The last attempt failed. A file that it could not find may appear under any name. */
  let failing = false;
  /** After a failure more files can matter, so look again at each change since the build started. */
  function markFailed() {
    failing = true;
    const paths = [...missed];
    missed.clear();
    for (const [path, event] of paths) changed(path, event);
  }
  function fail(status: Failure, diagnostics?: string) {
    if (closed) return;
    const local = {
      ...status,
      reason: localPaths(status.reason),
      nextStep: localPaths(status.nextStep),
      ...(status.message ? { message: localPaths(status.message) } : {}),
    };
    markFailed();
    discarded = 0;
    devtools.failed(local);
    options.report(diagnostics ? { ...local, diagnostics } : local);
  }

  let timer: NodeJS.Timeout | undefined;
  let building = false;
  let dirty = false;
  /** Build inputs changed since start. The watcher counts each change as it arrives. */
  let changes = 0;
  /** Builds in a row that a change made stale. */
  let discarded = 0;
  const pending = new Set<string>();

  async function rebuild() {
    // An immediate retry consumes the same edit that scheduled the debounce timer.
    clearTimeout(timer);
    const seen = changes;
    const files = [...pending].sort();
    pending.clear();
    missed.clear();
    devtools.building(++attempt, files);
    const before = signatures([...buildInputs(), ...files.map(file => resolve(file))]);
    known = before;
    // A save during the build or import makes this attempt stale. Build again instead of running
    // sources that the compiler did not check. A tool that writes sources during every build would
    // keep this going forever, so give up after a few attempts and say so. The last of many separate
    // saves ends the same way, so build once more after a pause.
    const stale = (discovered = false) => {
      const now = signatures(before.keys());
      const saved = [...now].filter(([file, sign]) => before.get(file) !== sign);
      if (!discovered && changes === seen && !saved.length) return false;
      for (const [file] of saved) pending.add(nameOf(file));
      if (++discarded < maxStaleBuilds) {
        dirty = true;
        return true;
      }
      dirty = false;
      clearTimeout(timer);
      missed.clear();
      // The events of these changes can still arrive. They must not start the next series.
      known = now;
      const status: Failure = {
        ok: false,
        code: "build",
        reason: `Build inputs changed during each of ${maxStaleBuilds} builds in a row, so none of them ran.`,
        nextStep:
          "Wait for one more build after the last save. If this message stays, stop tools that write project sources during the build, such as declaration output inside the project, then save again. The last successful build keeps running.",
      };
      if (discarded === maxStaleBuilds) {
        fail(status);
        discarded = maxStaleBuilds;
        schedule(quietMs);
      } else {
        // stderr already has this message. Wait for the next save.
        pending.clear();
        devtools.failed(status);
      }
      return true;
    };
    compiler = compile(controller.signal);
    const build = await compiler;
    compiler = undefined;
    if (closed) return;
    if (build.inputs.length) sources = build.inputs;
    if (build.ok) emitted = new Set(build.emitted);
    refreshInputs();
    // A new dependency could change while tsc runs without a watcher event.
    // Check it again with its signature in the baseline before any import.
    const discovered = build.ok && build.inputs.some(file => !before.has(file) && !emitted.has(file));
    if (discovered) for (const file of files) pending.add(file);
    if (!build.ok) markFailed();
    if (stale(discovered)) return;
    if (!build.ok) {
      const { failure, messages } = describeBuildFailure(build);
      return fail(
        {
          ...failure,
          nextStep: `${failure.file ? "Fix the error and save." : failure.nextStep} The last successful build keeps running.`,
        },
        messages,
      );
    }
    // A changed asset list can introduce new paths. Check them across the import too,
    // even if the watcher has not yet delivered a change event.
    for (const [file, sign] of signatures([...inputs].filter(file => !before.has(file)))) {
      before.set(file, sign);
    }
    let next: Project;
    let client: ClientImports;
    let replaced: () => void;
    try {
      await options.compiled?.();
      if (closed || stale()) return;
      // Read the client imports while the project loads. This never rejects.
      const reading = readClient(build.emitted);
      loading = {};
      // Node caches failed imports too, so every attempt needs a new key.
      let timeout: NodeJS.Timeout | undefined;
      try {
        next = await Promise.race([
          new Promise<never>((_, reject) => {
            cancelLoad = reject;
            timeout = setTimeout(() => reject(new LoadTimeout()), loadTimeoutMs);
          }),
          options.load(++imports),
        ]);
      } finally {
        cancelLoad = undefined;
        clearTimeout(timeout);
      }
      client = await reading;
      if (closed || stale()) return;
      if (loading.thrown) throw loading.thrown.error;
      if (next === current()) {
        return fail({
          ok: false,
          code: "game",
          reason: "The reload returned the same project as before.",
          nextStep:
            "Keep project sources in the game directory, or restart dev after edits outside it. The last successful build keeps running.",
        });
      }
      replaced = replace(next, generation + 1, client.modules);
    } catch (error) {
      if (closed) return;
      if (error instanceof LoadTimeout) {
        return fail({
          ok: false,
          code: "game",
          reason: `The project did not finish loading within ${loadTimeoutMs / 1000} s.`,
          nextStep:
            "Check top-level await in simwren.ts and its imports. The last successful build keeps running.",
        });
      }
      return fail(keepsRunning(options.describe(error)), errorDetail(error));
    } finally {
      loading = undefined;
    }
    generation++;
    running = imports;
    failing = false;
    for (const [file, sign] of before)
      if (sign !== "none" && isTypeScript(file) && !inputs.has(file)) unread.add(file);
    discarded = 0;
    devtools.reloaded(generation);
    options.report({ ok: true, generation, client });
    replaced();
  }

  function schedule(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      drain().catch(error => fail(keepsRunning(options.describe(error)), errorDetail(error)));
    }, ms);
  }

  /** The files at or below a path that differ from the last build. A path without a known file is new. */
  function differing(file: string) {
    const inside = file + sep;
    const files = [...known.keys()].filter(other => other === file || other.startsWith(inside));
    if (!files.length) return [file];
    return [...signatures(files)]
      .filter(([other, sign]) => known.get(other) !== sign)
      .map(([other]) => other);
  }

  function changed(path: string, event: string) {
    // After a failure, a new file of any type can be the module that the build could not find.
    const created = failing && event === "rename" && existsSync(path);
    if (!isBuildInput(path, inputs, { emitted, any: created, ...(failing ? {} : { unread }) })) {
      // Linux reports a new file as "rename" and then "change". Keep the first.
      if (building && (event === "rename" || !missed.has(path))) missed.set(path, event);
      return;
    }
    const names = differing(resolve(path)).map(nameOf);
    if (!names.length) return;
    if (names.includes(assetListFile)) refreshInputs();
    // A save after the last retry starts a new series.
    if (discarded > maxStaleBuilds) discarded = 0;
    changes++;
    for (const name of names) pending.add(name);
    schedule(discarded === maxStaleBuilds ? quietMs : debounceMs);
  }

  /** Compare the inputs with the last build and look for new sources, because an event can get lost. */
  function check() {
    for (const [file, sign] of signatures(known.keys()))
      if (known.get(file) !== sign) changed(nameOf(file), "rename");
    for (const file of typescriptFiles())
      if (!known.has(file) && !inputs.has(file) && !unread.has(file)) changed(nameOf(file), "rename");
  }

  /** Find the files that were saved after the first build started. No watcher ran then. */
  function checkFirstBuild(startedAt: number) {
    for (const [file, sign] of known) {
      // A file such as assets.json can be absent, but not a source that tsc read.
      if ((sign === "none" && !sources.includes(file)) || !savedSince(file, startedAt)) continue;
      known.set(file, "");
      changed(nameOf(file), "rename");
    }
    for (const file of typescriptFiles()) {
      if (inputs.has(file)) continue;
      if (savedSince(file, startedAt)) changed(nameOf(file), "rename");
      else unread.add(file);
    }
  }

  async function drain() {
    if (building) {
      dirty = true;
      return;
    }
    building = true;
    try {
      do {
        dirty = false;
        await rebuild();
      } while (dirty && !closed);
    } finally {
      building = false;
    }
  }

  let watchBroken = false;
  const watcher =
    options.watch !== false
      ? watchProject({
          changed,
          unnamed: check,
          failed(error) {
            // Report the first failure. Later ones usually repeat it for each directory.
            if (closed || watchBroken) return;
            watchBroken = true;
            const status = watchFailure(error);
            devtools.watchFailed(status);
            options.report({ ...status, diagnostics: errorDetail(error) });
          },
          warn(error) {
            // One event failed. The watchers still work, so only stderr hears about it.
            if (closed) return;
            options.report({
              ok: false,
              code: "watch",
              reason: "Cannot check one changed path. That change may not rebuild.",
              nextStep: "Check the project directory permissions, then save again.",
              diagnostics: errorDetail(error),
            });
          },
          recovered() {
            if (closed || !watchBroken) return;
            watchBroken = false;
            devtools.watchFailed({ ok: true });
          },
        })
      : undefined;

  const checks = watcher ? startChecksMs.map(ms => setTimeout(check, ms)) : [];
  if (watcher) checkFirstBuild(options.startedAt ?? Number.POSITIVE_INFINITY);

  /** Keep the host alive after an error in project code that no import or callback caught. */
  function uncaught(error: unknown) {
    const copy = throwingCopy(error);
    const live = copy === running || (copy === 0 && running === 1);
    // Project code can still fail after a stop, for example in its final save.
    if (closed && copy !== undefined) return threw(error, live);
    // A file or network error can lack a project frame. During a load, the project most likely caused it.
    if (loading && (copy === undefined || copy === imports)) {
      loading.thrown ??= { error };
      cancelLoad?.(error);
    } else if (copy !== undefined) threw(error, live);
    else if (process.listenerCount("uncaughtException") === 1) {
      // Not from the project. Let Node print it and exit as usual.
      process.off("uncaughtException", uncaught);
      process.nextTick(() => {
        throw error;
      });
    }
  }
  if (errorHandler) process.off("uncaughtException", errorHandler);
  errorHandler = uncaught;
  process.on("uncaughtException", uncaught);

  return function stop() {
    closed = true;
    watcher?.close();
    for (const pause of [timer, ...checks]) clearTimeout(pause);
    controller.abort();
    cancelLoad?.(new Error("Host closed."));
    return compiler;
  };
}
