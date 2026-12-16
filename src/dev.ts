import { promisify } from "node:util";
import { execFile, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { type FSWatcher, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { listenHost } from "./server/listen.ts";
import { assetFiles } from "./server/assets.ts";
import { roomClientFiles } from "./server/client-files.ts";
import { acceptsHost, observeSteps, requireLocalHost } from "./server.ts";
import type { Project } from "./project.ts";
import type { Trace } from "./testing/trace.ts";
import { type BuildStatus, createDevTools, devPrefix } from "./devtools/server.ts";

function failure(reason: string, nextStep: string, diagnostics = "") {
  return { ok: false as const, code: "build", reason, nextStep, diagnostics };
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
    );
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  // A successful tsc can still skip inputs or emit nothing. Never fall back to a previous build.
  const files = new Set(result.stdout.split(/\r?\n/).map(line => resolve(line)));
  for (const source of ["client.ts", "game.ts", "simwren.ts"]) {
    if (!files.has(resolve(source)))
      return failure(
        "TypeScript did not check " + source + ".",
        "Include the root game, project and client files in tsconfig.json.",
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
      );
    }
  }
  return { ok: true as const };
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

/** Watch the project root and its subdirectories, except dependencies, output and hidden files. */
function watchProject(changed: (path: string) => void) {
  const watchers = new Map<string, FSWatcher>();
  function add(directory: string) {
    if (watchers.has(directory)) return;
    try {
      const root = directory === ".";
      const watcher = watch(directory, { recursive: !root }, (_event, name) => {
        const path = name ? join(directory, name.toString()) : directory;
        if (ignored(path)) return;
        if (root && statSync(path, { throwIfNoEntry: false })?.isDirectory()) add(path);
        changed(path);
      });
      watcher.on("error", () => {
        watcher.close();
        watchers.delete(directory);
      });
      watchers.set(directory, watcher);
    } catch {
      // A directory can disappear between the listing and the watch.
    }
  }
  add(".");
  for (const entry of readdirSync(".", { withFileTypes: true })) {
    if (entry.isDirectory() && !ignored(entry.name)) add(entry.name);
  }
  return () => {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  };
}

/**
 * Add the overlay at the end of the body. A module script before the import map would
 * stop the browser from applying the map. Other routes keep their bytes.
 */
function devPage() {
  const html = readFileSync("index.html", "utf8");
  const tag = `<script type="module" src="${devPrefix}overlay.js"></script>`;
  const at = html.search(/<\/body>/i);
  return new TextEncoder().encode(at < 0 ? html + tag : html.slice(0, at) + tag + html.slice(at));
}

type Failure = Exclude<BuildStatus, { ok: true }>;

export interface WatchOptions {
  /** Import a fresh copy of the project. Each call passes a new key above 1. */
  load(key: number): Promise<Project>;
  /** Replay a trace with the current project and return the JSON of `simwren replay`. */
  replay(project: Project, trace: Trace): Promise<Record<string, unknown>>;
  /** Describe an error from project import or host creation. */
  describe(error: unknown): Failure;
  /** Report each reload and failure. Compiler messages arrive without the lists of read files. */
  report(event: { ok: true; generation: number } | (Failure & { diagnostics?: string })): void;
}

/**
 * Serve one room on loopback, rebuild after each saved change and replace the room after a
 * successful build. A failed build keeps the previous room. The caller owns shutdown.
 */
export async function startWatchHost(initial: Project, port: number, options: WatchOptions) {
  const scripts = new URL("./devtools/", import.meta.resolve("simwren/project"));
  let project = initial;
  let generation = 1;
  let imports = 1;
  let closed = false;
  const devtools = createDevTools({
    replay: trace => options.replay(project, trace),
    scripts: {
      overlay: fileURLToPath(new URL("overlay.js", scripts)),
      debugger: fileURLToPath(new URL("debugger.js", scripts)),
    },
  });
  const front = createServer((req, res) => {
    if (!acceptsHost(front, req.headers.host)) return res.writeHead(403).end();
    if (!devtools.handle(req, res)) host.server.emit("request", req, res);
  });
  requireLocalHost(front);
  // The current room checks the Host and Origin headers of each WebSocket upgrade.
  front.on("upgrade", (req, socket, head) => {
    if (!host.server.emit("upgrade", req, socket, head)) socket.destroy();
  });

  function room(next: Project) {
    const created = next.createHost({
      ...browserFiles(),
      "/": ["text/html", devPage()],
      "/simwren-client.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/client"))],
    });
    requireLocalHost(created.server, front);
    observeSteps(created.server, (ms, tick) => devtools.recordStep(ms, tick));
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

  let host = room(project);
  let timer: NodeJS.Timeout | undefined;
  let building = false;
  let dirty = false;

  async function rebuild() {
    const build = await buildProject();
    if (closed) return;
    if (!build.ok) {
      const { diagnostics, ...failure } = build;
      const located = compilerError(diagnostics);
      const where = located.file ? `${located.file}:${located.line}:${located.column}` : undefined;
      const status: Failure = {
        ...failure,
        ...(where ? { reason: `TypeScript compilation failed in ${where}.` } : {}),
        nextStep: where
          ? "Fix the error and save. The last successful build keeps running."
          : `${failure.nextStep} The last successful build keeps running.`,
        ...located,
      };
      devtools.failed(status);
      // Keep compiler messages. Drop the file lists that the build reads.
      const messages = diagnostics
        .split(/\r?\n/)
        .filter(line => line.trim() && !line.startsWith("TSFILE: ") && !isAbsolute(line))
        .join("\n");
      return options.report({ ...status, diagnostics: messages });
    }
    let next: Project;
    let created: typeof host;
    try {
      // Node caches failed imports too, so every attempt needs a new key.
      next = await options.load(++imports);
      if (closed) return;
      created = room(next);
    } catch (error) {
      const status = options.describe(error);
      devtools.failed(status);
      return options.report(status);
    }
    const old = host;
    project = next;
    host = created;
    generation++;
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

  const unwatch = watchProject(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      drain().catch(error => {
        const status = options.describe(error);
        devtools.failed(status);
        options.report(status);
      });
    }, 100);
  });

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
    unwatch();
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
