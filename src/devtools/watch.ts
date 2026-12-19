import { type FSWatcher, readdirSync, statSync, watch } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

// Editors write swap and backup files beside the source. The build writes dist.
function ignored(path: string) {
  return path
    .split(/[\\/]/)
    .some(
      part =>
        part === "node_modules" ||
        part === "dist" ||
        part.startsWith(".") ||
        part.endsWith("~") ||
        /\.sw[px]$/.test(part) ||
        part === "4913",
    );
}

/** Root files that every build reads, besides the sources that tsc lists. */
export const projectFiles = ["package.json", "tsconfig.json", "index.html", "assets.json"];

/**
 * Decide whether a saved path can change the build. `inputs` holds absolute paths: the files tsc read
 * in the last build, the tsconfig files and the declared assets. A new TypeScript file counts too,
 * because tsc has not listed it yet. Tool output, such as a recorded trace or a README edit, does not
 * rebuild. Files that tsc wrote in the last build (`emitted`) never count. `any` makes every other
 * file count, for a file that a failed build could not find.
 */
export function isBuildInput(
  path: string,
  inputs: ReadonlySet<string>,
  options: { emitted?: ReadonlySet<string>; any?: boolean } = {},
) {
  if (ignored(path)) return false;
  const file = resolve(path);
  if (options.emitted?.has(file)) return false;
  if (inputs.has(file) || options.any) return true;
  const name = relative(".", file).split(sep).join("/");
  if (projectFiles.includes(name) || /\.(?:[cm]?ts|tsx)$/.test(name)) return true;
  // A directory that holds inputs can disappear or come back as a whole.
  const prefix = file + sep;
  for (const input of inputs) if (input.startsWith(prefix)) return true;
  return false;
}

export const errorCode = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

export interface WatchDependencies {
  watch: (
    directory: string,
    options: { recursive: boolean },
    listener: (event: string, name: string | Buffer | null) => void,
  ) => FSWatcher;
  /** `ino`, `dev` and `birthtimeMs` tell a recreated directory from the same one. */
  stat: (
    path: string,
  ) =>
    | { isDirectory(): boolean; ino?: number | bigint; dev?: number | bigint; birthtimeMs?: number }
    | undefined;
}

const fileSystem: WatchDependencies = {
  watch: (directory, options, listener) => watch(directory, options, listener),
  stat: path => statSync(path, { throwIfNoEntry: false }),
};

export interface WatchHandlers {
  /** A path changed. `event` is "rename" when a file appeared or disappeared. */
  changed(path: string, event: string): void;
  /** A directory has no working watcher, so saved edits in it do not reach `changed`. */
  failed(error: unknown): void;
  /** A single event could not be handled, for example a stat that the system refused. Watching goes on. */
  warn?(error: unknown): void;
  /** Every directory that failed has a watcher again or no longer exists. */
  recovered?(): void;
}

/**
 * Watch the project root and its subdirectories, except dependencies, output and hidden files.
 * A removed directory ends its watcher without an error.
 */
export function watchProject(handlers: WatchHandlers, dependencies = fileSystem) {
  const watchers = new Map<string, { watcher: FSWatcher; identity: string }>();
  /** Directories without a working watcher. */
  const broken = new Set<string>();
  let closed = false;
  function remove(directory: string, watcher?: FSWatcher) {
    const current = watchers.get(directory);
    if (!current || (watcher && current.watcher !== watcher)) return;
    current.watcher.close();
    watchers.delete(directory);
  }
  function fail(directory: string, error: unknown) {
    broken.add(directory);
    handlers.failed(error);
  }
  function heal(directory: string) {
    if (broken.delete(directory) && !broken.size && !closed) handlers.recovered?.();
  }
  function exists(directory: string) {
    try {
      return Boolean(dependencies.stat(directory));
    } catch {
      return true;
    }
  }
  /**
   * Watch a directory. `replace` starts a new watcher when the directory is a new one with the same
   * name, or when its watcher stopped. An event on the same directory keeps its watcher.
   */
  function add(directory: string, replace = false) {
    const info = dependencies.stat(directory);
    if (!info?.isDirectory()) {
      remove(directory);
      return heal(directory);
    }
    const identity = `${info.dev}:${info.ino}:${info.birthtimeMs}`;
    const current = watchers.get(directory);
    if (current && (!replace || current.identity === identity)) return;
    remove(directory);
    const root = directory === ".";
    let watcher: FSWatcher;
    try {
      watcher = dependencies.watch(directory, { recursive: !root }, (event, name) => {
        if (closed) return;
        try {
          const path = name ? join(directory, name.toString()) : directory;
          if (ignored(path)) return;
          // The root reports each top-level directory that appears, disappears or comes back.
          if (root && name) add(path, true);
          handlers.changed(path, event);
        } catch (error) {
          (handlers.warn ?? handlers.failed)(error);
        }
      });
    } catch (error) {
      // A directory can disappear between the listing and the watch.
      if (errorCode(error) === "ENOENT") heal(directory);
      else fail(directory, error);
      return;
    }
    watcher.on("error", error => {
      remove(directory, watcher);
      if (!closed && exists(directory) && errorCode(error) !== "ENOENT") fail(directory, error);
      else heal(directory);
    });
    watchers.set(directory, { watcher, identity });
    heal(directory);
  }
  try {
    add(".");
    for (const entry of readdirSync(".", { withFileTypes: true })) {
      if (entry.isDirectory() && !ignored(entry.name)) add(entry.name);
    }
  } catch (error) {
    handlers.failed(error);
  }
  return {
    /** The directories with a watcher, for tests. */
    directories: () => [...watchers.keys()].sort(),
    close() {
      closed = true;
      for (const { watcher } of watchers.values()) watcher.close();
      watchers.clear();
    },
  };
}
