import { type Dirent, type FSWatcher, lstatSync, readdirSync, statSync, watch } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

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

export const isTypeScript = (path: string) => /\.(?:[cm]?ts|tsx)$/.test(path);

/** Each TypeScript file of the project as an absolute path. It skips links, so a loop cannot trap it. */
export function typescriptFiles(directory = "."): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap(entry => {
    const path = join(directory, entry.name);
    if (ignored(path)) return [];
    if (entry.isDirectory()) return typescriptFiles(path);
    return entry.isFile() && isTypeScript(path) ? [resolve(path)] : [];
  });
}

/**
 * Decide whether a saved path can change the build. `inputs` holds absolute paths: the files tsc read
 * in the last build, the tsconfig files and the declared assets. A new TypeScript file counts too,
 * because tsc has not listed it yet. One that the last build saw and did not read (`unread`) does not.
 * Tool output, such as a recorded trace or a README edit, does not rebuild. Files that tsc wrote in the
 * last build (`emitted`) never count. `any` makes every other file count, for a file that a failed
 * build could not find.
 */
export function isBuildInput(
  path: string,
  inputs: ReadonlySet<string>,
  options: { emitted?: ReadonlySet<string>; unread?: ReadonlySet<string>; any?: boolean } = {},
) {
  if (ignored(path)) return false;
  const file = resolve(path);
  if (options.emitted?.has(file)) return false;
  if (inputs.has(file) || options.any) return true;
  if (options.unread?.has(file)) return false;
  const name = relative(".", file).split(sep).join("/");
  if (projectFiles.includes(name) || isTypeScript(name)) return true;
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
  isLink: (path: string) => boolean;
  list: (directory: string) => Pick<Dirent, "name" | "isDirectory" | "isSymbolicLink">[];
  /**
   * Whether the system watches a whole tree through one watcher. The root then needs no other one. On
   * macOS, each new watcher restarts the event stream of the process and can lose an edit. On Linux,
   * Node emulates this with a watcher per path. That emulation misses edits after a file or directory
   * is replaced.
   */
  recursive: boolean;
}

const fileSystem: WatchDependencies = {
  watch: (directory, options, listener) => watch(directory, options, listener),
  stat: path => statSync(path, { throwIfNoEntry: false }),
  isLink: path => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false,
  list: directory => readdirSync(directory, { withFileTypes: true }),
  recursive: process.platform !== "linux",
};

export interface WatchHandlers {
  /** A path changed. `event` is "rename" when a file appeared or disappeared. */
  changed(path: string, event: string): void;
  /** The system reported a change without a name, for example after it dropped events. */
  unnamed?(): void;
  /** A directory has no working watcher, so saved edits in it do not reach `changed`. */
  failed(error: unknown): void;
  /** A single event could not be handled, for example a stat that the system refused. Watching goes on. */
  warn?(error: unknown): void;
  /** Every directory that failed has a watcher again or no longer exists. */
  recovered?(): void;
}

/**
 * Watch the project root and its subdirectories. Changes to dependencies, output and hidden files are
 * not reported. Without native recursion, each directory has its own watcher. A removed directory ends
 * its watcher without an error. A link below a top-level directory then reports changes in its direct target.
 */
export function watchProject(handlers: WatchHandlers, overrides: Partial<WatchDependencies> = {}) {
  const dependencies = { ...fileSystem, ...overrides };
  const watchers = new Map<string, { watcher: FSWatcher; identity: string }>();
  /** Paths without a working watcher. */
  const broken = new Set<string>();
  let closed = false;
  function remove(path: string, watcher?: FSWatcher) {
    const current = watchers.get(path);
    if (!current || (watcher && current.watcher !== watcher)) return;
    current.watcher.close();
    watchers.delete(path);
  }
  /** Close the watchers of a path and of everything below it, and forget their failures. */
  function forget(path: string) {
    const inside = (other: string) => path === "." || other === path || other.startsWith(path + sep);
    for (const other of [...watchers.keys()]) if (inside(other)) remove(other);
    for (const other of [...broken]) if (inside(other)) broken.delete(other);
  }
  function fail(path: string, error: unknown) {
    broken.add(path);
    handlers.failed(error);
  }
  /** Run a change to the watchers, then report whether it ended the last failure. */
  function update(change: () => void) {
    const failing = broken.size > 0;
    try {
      change();
    } finally {
      if (failing && !broken.size && !closed) handlers.recovered?.();
    }
  }
  function exists(path: string) {
    try {
      return Boolean(dependencies.stat(path));
    } catch {
      return true;
    }
  }
  /**
   * Watch a directory or a link. A new one with the same name, or one whose watcher stopped, gets a
   * new watcher. Otherwise the watcher stays. `report` names the files that a new directory holds,
   * because they can arrive before its watcher.
   */
  function add(path: string, report: boolean) {
    const link = !dependencies.recursive && dirname(path) !== "." && dependencies.isLink(path);
    const info = dependencies.stat(path);
    // Most paths are ordinary files or new directories. Nothing below them has a watcher, so skip the search.
    const known = watchers.has(path) || broken.has(path);
    if (!info || !(link || info.isDirectory())) return known ? forget(path) : undefined;
    const identity = `${info.dev}:${info.ino}:${info.birthtimeMs}`;
    if (watchers.get(path)?.identity === identity && !broken.has(path)) return;
    if (known) forget(path);
    let watcher: FSWatcher;
    try {
      watcher = dependencies.watch(path, { recursive: dependencies.recursive }, (event, name) => {
        if (closed) return;
        try {
          if (!name && !link) handlers.unnamed?.();
          const changed = name && !link ? join(path, name.toString()) : path;
          if (ignored(changed)) return;
          // Each directory reports the ones that appear, disappear or come back in it.
          if (name && !dependencies.recursive) update(() => add(changed, true));
          handlers.changed(changed, link ? "rename" : event);
        } catch (error) {
          (handlers.warn ?? handlers.failed)(error);
        }
      });
    } catch (error) {
      // A directory can disappear between the listing and the watch. The build cannot read the
      // target of a link either if the system denies access.
      const code = errorCode(error);
      if (code !== "ENOENT" && !(link && code === "EACCES")) fail(path, error);
      return;
    }
    watcher.on("error", error => {
      remove(path, watcher);
      update(() => {
        if (!closed && exists(path) && errorCode(error) !== "ENOENT") fail(path, error);
        else forget(path);
      });
    });
    watchers.set(path, { watcher, identity });
    // Read the directory after its watcher starts, so no file falls between the two.
    if (!link && !dependencies.recursive) scan(path, report);
  }
  function scan(directory: string, report: boolean) {
    let entries: ReturnType<WatchDependencies["list"]>;
    try {
      entries = dependencies.list(directory);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") fail(directory, error);
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (ignored(path)) continue;
      try {
        if (entry.isDirectory() || (directory !== "." && entry.isSymbolicLink())) add(path, report);
      } catch (error) {
        // A link that the system cannot resolve, such as a loop, holds nothing to watch.
        if (entry.isDirectory()) fail(path, error);
      }
      if (report) handlers.changed(path, "rename");
    }
  }
  try {
    add(".", false);
  } catch (error) {
    handlers.failed(error);
  }
  return {
    /** The paths with a watcher, for tests. */
    directories: () => [...watchers.keys()].sort(),
    close() {
      closed = true;
      for (const { watcher } of watchers.values()) watcher.close();
      watchers.clear();
    },
  };
}
