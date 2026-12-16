import { promisify } from "node:util";
import { execFile, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, type FSWatcher, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Duplex } from "node:stream";
import { listenHost } from "./server/listen.ts";
import { assetFiles, assetListFile } from "./server/assets.ts";
import { roomClientFiles } from "./server/client-files.ts";
import { acceptsHost, observeSteps, requireLocalHost } from "./server.ts";
import type { Project } from "./project.ts";
import type { Trace } from "./testing/trace.ts";
import { type BuildStatus, createDevTools, devPrefix } from "./devtools/server.ts";

function failure(reason: string, nextStep: string, diagnostics = "", inputs: string[] = []) {
  return { ok: false as const, code: "build", reason, nextStep, diagnostics, inputs };
}

/** Compile the trusted game directory before importing rules or serving any assets. */
export async function buildProject() {
  const compiler = "node_modules/typescript/bin/tsc";
  try {
    for (const file of [
      "package.json",
      "tsconfig.json",
      "simwren.ts",
      "game.ts",
      "client.ts",
      "index.html",
    ]) {
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
        return failure(`Missing project file: ${file}.`, "Restore the file or run from the game directory.");
      }
    }
    if (JSON.parse(readFileSync("package.json", "utf8"))?.type !== "module") {
      return failure("Expected an ESM project.", 'Set "type": "module" in package.json.');
    }
    if (!statSync(compiler, { throwIfNoEntry: false })?.isFile()) {
      return failure("TypeScript is missing.", "Install typescript@7 and @types/node locally with npm.");
    }
  } catch {
    return failure("Cannot read the project.", "Check file permissions and the JSON in package.json.");
  }

  let child: ChildProcess | undefined;
  let cancelled = false;
  const stop = () => {
    cancelled = true;
    child?.kill("SIGKILL");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let result: { stdout: string };
  try {
    const compilerRun = promisify(execFile)(
      process.execPath,
      [
        compiler,
        "--project",
        "tsconfig.json",
        // TypeScript treats --strict as a default. Explicit tsconfig overrides otherwise win.
        "--strict",
        "--alwaysStrict",
        "--noImplicitAny",
        "--noImplicitThis",
        "--strictBindCallApply",
        "--strictBuiltinIteratorReturn",
        "--strictFunctionTypes",
        "--strictNullChecks",
        "--strictPropertyInitialization",
        "--useUnknownInCatchVariables",
        "--noCheck",
        "false",
        "--noEmitOnError",
        "--pretty",
        "false",
        "--rootDir",
        ".",
        "--listFiles",
        "--listEmittedFiles",
      ],
      { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
    );
    child = compilerRun.child;
    child.stdin?.end();
    result = await compilerRun;
    if (cancelled) return failure("Build stopped.", "Retry the command.");
  } catch (error) {
    const output = error as { stdout?: string; stderr?: string };
    return failure(
      cancelled ? "Build stopped." : "TypeScript compilation failed.",
      "Check the compiler diagnostics and local dependencies, then retry.",
      [output.stdout, output.stderr].filter(Boolean).join("\n"),
      sourceInputs(output.stdout ?? ""),
    );
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  // A successful tsc can still skip inputs or emit nothing. Never fall back to a previous build.
  const files = new Set(result.stdout.split(/\r?\n/).map(line => resolve(line)));
  const inputs = sourceInputs(result.stdout);
  for (const source of ["client.ts", "game.ts", "simwren.ts"]) {
    if (!files.has(resolve(source)))
      return failure(
        "TypeScript did not check " + source + ".",
        "Include the root game, project and client files in tsconfig.json.",
        "",
        inputs,
      );
  }
  const prefix = "TSFILE: ";
  const emitted = new Set(
    result.stdout
      .split(/\r?\n/)
      .filter(line => line.startsWith(prefix))
      .map(line => resolve(line.slice(prefix.length))),
  );
  for (const file of ["dist/client.js", "dist/game.js", "dist/simwren.js"]) {
    if (!emitted.has(resolve(file))) {
      return failure(
        `TypeScript did not emit ${file}.`,
        "Include all project sources and emit to dist in tsconfig.json.",
        "",
        inputs,
      );
    }
  }
  return { ok: true as const, inputs, emitted: [...emitted] };
}

const inProject = (file: string, root = resolve(".") + sep) =>
  file.startsWith(root) && !file.slice(root.length).split(sep).includes("node_modules");

/**
 * The project files that tsc read, from `--listFiles`, and the local configs that tsconfig.json
 * extends. Dependencies and emitted files stay out.
 */
function sourceInputs(stdout: string) {
  const sources = stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => isAbsolute(line))
    .map(line => resolve(line));
  return [...new Set([...sources, ...configChain()])].filter(file => inProject(file));
}

/** Remove comments and trailing commas, which tsconfig files allow and JSON does not. */
function stripJsonComments(text: string) {
  let out = "";
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '"') {
      const start = at;
      for (at++; at < text.length && text[at] !== '"'; at++) if (text[at] === "\\") at++;
      out += text.slice(start, at + 1);
    } else if (char === "/" && text[at + 1] === "/") {
      while (at < text.length && text[at] !== "\n") at++;
      out += "\n";
    } else if (char === "/" && text[at + 1] === "*") {
      const end = text.indexOf("*/", at + 2);
      at = end < 0 ? text.length : end + 1;
      out += " ";
    } else out += char;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

/**
 * `tsconfig.json` and each local file in its `extends` chain, as absolute paths. A missing file stays
 * in the list, so its creation rebuilds. Package configs are dependencies and stay out.
 */
export function configChain(file = "tsconfig.json") {
  const chain: string[] = [];
  const queue = [resolve(file)];
  while (queue.length && chain.length < 32) {
    const current = queue.shift() as string;
    if (chain.includes(current)) continue;
    chain.push(current);
    let extended: unknown;
    try {
      extended = JSON.parse(stripJsonComments(readFileSync(current, "utf8")))?.extends;
    } catch {
      continue;
    }
    for (const name of Array.isArray(extended) ? extended : [extended]) {
      if (typeof name !== "string" || !(/^\.\.?[\\/]/.test(name) || isAbsolute(name))) continue;
      const next = resolve(dirname(current), name);
      queue.push(next.endsWith(".json") || existsSync(next) ? next : `${next}.json`);
    }
  }
  return chain;
}

function browserFiles(): Parameters<Project["createHost"]>[0] {
  return {
    "/": ["text/html", "index.html"],
    "/client.js": ["text/javascript", "dist/client.js"],
    "/simwren-ui.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/ui"))],
    "/simwren-level.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/level"))],
    "/simwren-assets.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/assets"))],
    "/simwren-audio.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/audio"))],
    "/simwren-predict.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/predict"))],
    ...assetFiles(),
  };
}

/** Start one local room after a successful build. The caller owns shutdown. */
export async function startDevHost(project: Project, port = 0) {
  return listenLocal(
    project.createHost({
      ...browserFiles(),
      "/simwren-client.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/client"))],
    }),
    port,
  );
}

export function privateHost(project: Project) {
  if (!project.createRoomHost) throw new Error("Project has no private host.");
  return project.createRoomHost({ ...browserFiles(), ...roomClientFiles() });
}

export function listenLocal(host: Parameters<typeof listenHost>[0], port: number) {
  requireLocalHost(host.server);
  return listenHost(host, port, "127.0.0.1");
}

/** Find the first located error in `tsc --pretty false` output. Paths are project-relative. */
export function compilerError(diagnostics: string) {
  for (const line of diagnostics.split(/\r?\n/)) {
    const match = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line.trim());
    if (match) {
      const [, file = "", row, column, code, text] = match;
      return {
        file: relative(".", resolve(file)).split(sep).join("/"),
        line: Number(row),
        column: Number(column),
        message: `${code}: ${text}`,
      };
    }
  }
  const general = /^error (TS\d+): (.*)$/m.exec(diagnostics);
  return general ? { message: `${general[1]}: ${general[2]}` } : {};
}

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
const projectFiles = ["package.json", "tsconfig.json", "index.html", "assets.json"];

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

const errorCode = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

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

/**
 * Add the overlay at the end of the body. A module script before the import map would
 * stop the browser from applying the map. Other routes keep their bytes.
 */
export function devPage(html: string, tag: string) {
  const at = html.toLowerCase().lastIndexOf("</body>");
  return at < 0 ? html + tag : html.slice(0, at) + tag + html.slice(at);
}

/** Replace the project root in a message with ".", so pages and logs show relative paths. */
export function localPaths(text: string, root = resolve(".")) {
  const url = pathToFileURL(root).href;
  return text
    .replaceAll(/\?simwren-import=\d+/g, "")
    .replaceAll(url, ".")
    .replaceAll(root, ".");
}

/** The message and first project stack frame of an import error, for stderr only. */
export function errorDetail(error: unknown, root = resolve(".")) {
  if (!(error instanceof Error)) return localPaths(String(error), root);
  const lines = [`${error.name}: ${error.message.split("\n").slice(0, 6).join("\n")}`];
  const url = pathToFileURL(root).href;
  const frame = error.stack
    ?.split("\n")
    .find(line => /^\s+at /.test(line) && (line.includes(url) || line.includes(root)));
  if (frame) lines.push(frame.trim());
  return localPaths(lines.join("\n"), root);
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
  report(event: { ok: true; generation: number } | (Failure & { diagnostics?: string })): void;
  /** The files that the first build read. Later builds replace them. */
  inputs?: readonly string[];
  /** The files that the first build wrote. Changes to them never rebuild. */
  emitted?: readonly string[];
  /** Add the overlay to the page. Default true. */
  overlay?: boolean;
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
      result.set(file, stats ? `${stats.ino}:${stats.size}:${stats.mtimeMs}` : "none");
    } catch {
      result.set(file, "unreadable");
    }
  }
  return result;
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

/** Give up after this many builds in a row whose inputs changed before they could run. */
export const maxStaleBuilds = 5;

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

/**
 * Serve one room on loopback, rebuild after each saved change and replace the room after a
 * successful build. A failed build keeps the previous room. The caller owns shutdown.
 */
export async function startWatchHost(initial: Project, port: number, options: WatchOptions) {
  const modules = fileURLToPath(new URL("./", import.meta.resolve("simwren/project")));
  const watching = options.watch ?? true;
  const loadTimeoutMs = options.loadTimeoutMs ?? 10000;
  let project = initial;
  let generation = 1;
  let attempt = 1;
  let imports = 1;
  let closed = false;
  let sources = options.inputs ?? [];
  let emitted = new Set(options.emitted ?? []);
  let inputs = new Set<string>();
  /** Join the compiler inputs and the declared assets, which tsc does not read. */
  const refreshInputs = () => {
    inputs = new Set([...sources, ...declaredAssets()]);
  };
  refreshInputs();
  /** The last attempt failed. A file that it could not find may appear under any name. */
  let failing = false;
  const devtools = createDevTools({
    replay: trace => options.replay(project, trace),
    modules,
    watching,
  });
  const { boot } = devtools.status();
  const refuse = (socket: Duplex) => {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
  };
  const front = createServer((req, res) => {
    if (!acceptsHost(front, req.headers.host)) return res.writeHead(403).end();
    if (!devtools.handle(req, res)) host.server.emit("request", req, res);
  });
  requireLocalHost(front);
  // Developer events and the current room both check the Host and Origin headers of each upgrade.
  front.on("upgrade", (req, socket, head) => {
    if (req.url?.startsWith(devPrefix) && !acceptsHost(front, req.headers.host)) return refuse(socket);
    if (devtools.upgrade(req, socket, head)) return;
    if (!host.server.emit("upgrade", req, socket, head)) socket.destroy();
  });

  function room(next: Project, stamp: number) {
    const html = readFileSync("index.html", "utf8");
    const tag = `<script type="module" src="${devPrefix}devtools/overlay.js" data-simwren-boot="${boot}" data-simwren-generation="${stamp}"></script>`;
    const created = next.createHost({
      ...browserFiles(),
      "/": ["text/html", new TextEncoder().encode(options.overlay === false ? html : devPage(html, tag))],
      "/simwren-client.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/client"))],
    });
    requireLocalHost(created.server, front);
    observeSteps(created.server, {
      step: (ms, publishMs, tick) => devtools.recordStep(ms, publishMs, tick),
      idle: () => devtools.idle(),
    });
    return created;
  }

  function retire(old: typeof host, code: number, reason: string) {
    old.sockets.close();
    for (const peer of old.sockets.clients) peer.close(code, reason);
    // The room clears its tick timer when its server closes. The front server owns the port.
    old.server.close();
    setTimeout(() => {
      for (const peer of old.sockets.clients) peer.terminate();
    }, 1000).unref();
  }

  function fail(status: Failure, diagnostics?: string) {
    const local = {
      ...status,
      reason: localPaths(status.reason),
      nextStep: localPaths(status.nextStep),
      ...(status.message ? { message: localPaths(status.message) } : {}),
    };
    failing = true;
    discarded = 0;
    devtools.failed(local);
    options.report(diagnostics ? { ...local, diagnostics } : local);
  }

  let host = room(project, generation);
  let timer: NodeJS.Timeout | undefined;
  let building = false;
  let dirty = false;
  /** Build inputs changed since start. The watcher counts each change as it arrives. */
  let changes = 0;
  /** Builds in a row that a change made stale. */
  let discarded = 0;
  const pending = new Set<string>();

  async function rebuild() {
    const seen = changes;
    const files = [...pending].sort();
    pending.clear();
    devtools.building(++attempt, files);
    const watched = new Set([...inputs, ...projectFiles.map(file => resolve(file))]);
    const before = signatures(watched);
    // A save during the build or import makes this attempt stale. Build again instead of running
    // sources that the compiler did not check. A tool that writes sources during every build would
    // keep this going forever, so give up after a few attempts and say so.
    const stale = () => {
      if (
        changes === seen &&
        [...signatures(before.keys())].every(([file, sign]) => before.get(file) === sign)
      )
        return false;
      if (++discarded < maxStaleBuilds) {
        dirty = true;
        return true;
      }
      dirty = false;
      clearTimeout(timer);
      pending.clear();
      fail({
        ok: false,
        code: "build",
        reason: `Build inputs changed during each of ${maxStaleBuilds} builds in a row, so none of them ran.`,
        nextStep:
          "Stop tools that write project sources during the build, such as declaration output inside the project, then save again. The last successful build keeps running.",
      });
      return true;
    };
    const build = await buildProject();
    if (closed) return;
    if (build.inputs.length) sources = build.inputs;
    if (build.ok) emitted = new Set(build.emitted);
    refreshInputs();
    if (stale()) return;
    if (!build.ok) {
      const { diagnostics, inputs: _inputs, ...failure } = build;
      const located = compilerError(diagnostics);
      const where = located.file ? `${located.file}:${located.line}:${located.column}` : undefined;
      // Keep compiler messages. Drop the file lists that the build reads.
      const messages = diagnostics
        .split(/\r?\n/)
        .filter(line => line.trim() && !line.startsWith("TSFILE: ") && !isAbsolute(line))
        .join("\n");
      return fail(
        {
          ...failure,
          ...(where ? { reason: `TypeScript compilation failed in ${where}.` } : {}),
          nextStep: where
            ? "Fix the error and save. The last successful build keeps running."
            : `${failure.nextStep} The last successful build keeps running.`,
          ...located,
        },
        messages,
      );
    }
    let next: Project;
    let created: typeof host;
    try {
      await options.compiled?.();
      if (stale()) return;
      // Node caches failed imports too, so every attempt needs a new key.
      let timeout: NodeJS.Timeout | undefined;
      try {
        next = await Promise.race([
          options.load(++imports),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new LoadTimeout()), loadTimeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
      if (closed || stale()) return;
      if (next === project) {
        return fail({
          ok: false,
          code: "game",
          reason: "The reload returned the same project as before.",
          nextStep:
            "Keep project sources in the game directory, or restart dev after edits outside it. The last successful build keeps running.",
        });
      }
      created = room(next, generation + 1);
    } catch (error) {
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
    }
    const old = host;
    project = next;
    host = created;
    generation++;
    failing = false;
    discarded = 0;
    retire(old, 1012, "Reloading");
    devtools.reloaded(generation);
    options.report({ ok: true, generation });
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
  const watcher = watching
    ? watchProject({
        changed(path, event) {
          // After a failure, a new file of any type can be the module that the build could not find.
          const created = failing && event === "rename" && existsSync(path);
          if (!isBuildInput(path, inputs, { emitted, any: created })) return;
          const name = relative(".", resolve(path)).split(sep).join("/");
          if (name === assetListFile) refreshInputs();
          changes++;
          pending.add(name);
          clearTimeout(timer);
          timer = setTimeout(() => {
            drain().catch(error => fail(keepsRunning(options.describe(error)), errorDetail(error)));
          }, 100);
        },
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

  try {
    front.listen(port, "127.0.0.1");
    await once(front, "listening");
  } catch (error) {
    await close();
    throw error;
  }
  const bound = front.address();
  if (!bound || typeof bound === "string") throw new Error("No TCP address.");

  async function close() {
    if (closed) return;
    closed = true;
    watcher?.close();
    clearTimeout(timer);
    devtools.close();
    const done = front.listening ? once(front, "close") : Promise.resolve();
    front.close();
    retire(host, 1001, "Server stopped");
    front.closeIdleConnections();
    const timeout = setTimeout(() => front.closeAllConnections(), 1000);
    try {
      await done;
    } finally {
      clearTimeout(timeout);
    }
  }

  return { port: bound.port, close, status: devtools.status };
}
