import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import type { Duplex } from "node:stream";
import { listenHost } from "./server/listen.ts";
import { assetFiles } from "./server/assets.ts";
import { type ClientModules, moduleRoutes, roomClientFiles } from "./server/client-files.ts";
import { serveAssets } from "./server/host.ts";
import {
  acceptsHost,
  canRecordMatch,
  canReportTraffic,
  chooseSeats,
  fillSeats,
  matchOf,
  observeSteps,
  permitAddress,
  requireLocalHost,
  slotsOf,
} from "./server.ts";
import type { Project } from "./project.ts";
import { type ClientImports, clientImports, unchecked } from "./devtools/imports.ts";
import { type MatchChange, matchKeeper } from "./devtools/keep-match.ts";
import { createLag } from "./devtools/lag.ts";
import { failedRecorder, type MatchRecorder, recordMatch } from "./devtools/recording.ts";
import { seatMemory, tabSeat } from "./devtools/seat-memory.ts";
import { createDevTools, devPrefix } from "./devtools/server.ts";
import { matchText, maxPageErrors, pagePlace } from "./devtools/model.ts";
import { errorDetail, startReload, type WatchOptions } from "./devtools/reload.ts";

export { buildProject, compilerError, configChain } from "./devtools/build.ts";
export { errorDetail, localPaths, maxStaleBuilds, type WatchOptions } from "./devtools/reload.ts";
export { isBuildInput, watchProject, type WatchDependencies, type WatchHandlers } from "./devtools/watch.ts";

/** The scripts that a page can import. A private host adds its own two. */
function scriptFiles(): Record<string, [string, string]> {
  return {
    "/client.js": ["text/javascript", "dist/client.js"],
    "/simwren-ui.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/ui"))],
    "/simwren-level.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/level"))],
    "/simwren-assets.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/assets"))],
    "/simwren-audio.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/audio"))],
    "/simwren-predict.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/predict"))],
    "/simwren-input.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/input"))],
    "/simwren-physics.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/physics"))],
  };
}

const noModules: ClientModules = new Map();
const maxLateErrors = 20;

function browserFiles(modules: ClientModules): Parameters<Project["createHost"]>[0] {
  return {
    ...moduleRoutes(modules),
    "/": ["text/html", "index.html"],
    ...scriptFiles(),
    ...assetFiles(),
  };
}

function singleRoomFiles(modules: ClientModules): Parameters<Project["createHost"]>[0] {
  return {
    ...browserFiles(modules),
    "/simwren-client.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/client"))],
  };
}

/** Find the game modules that the built client imports, and each import that the default page cannot load. */
export async function readClientImports(emitted: readonly string[]): Promise<ClientImports> {
  try {
    return await clientImports(emitted, Object.keys({ ...scriptFiles(), ...roomClientFiles() }));
  } catch {
    // This check must never stop a build that works.
    return { modules: noModules, warnings: [unchecked] };
  }
}

/** Start one local room after a successful build. The caller owns shutdown. */
export async function startDevHost(project: Project, port = 0, modules = noModules) {
  return listenLocal(project.createHost(singleRoomFiles(modules)), port);
}

/** Serve the built client on loopback without a room, so no rules run. Return the port. */
export async function startFileHost(modules = noModules) {
  const server = serveAssets(singleRoomFiles(modules));
  requireLocalHost(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const bound = server.address();
  if (!bound || typeof bound === "string") throw new Error("No TCP address.");
  return bound.port;
}

export function privateHost(project: Project, modules = noModules) {
  if (!project.createRoomHost) throw new Error("Project has no private host.");
  return project.createRoomHost({ ...browserFiles(modules), ...roomClientFiles() });
}

/** Listen on loopback, or only on the given IPv4 address of this computer. */
export function listenLocal(host: Parameters<typeof listenHost>[0], port: number, address?: string) {
  requireLocalHost(host.server);
  if (address !== undefined) permitAddress(host.server, address);
  return listenHost(host, port, address ?? "127.0.0.1");
}

/**
 * Add the overlay at the end of the body. A module script before the import map would
 * stop the browser from applying the map. Other routes keep their bytes.
 * The `early` script goes before the first script of the page.
 */
export function devPage(html: string, tag: string, early = ""): string {
  const first = [...html.matchAll(/<!--[\s\S]*?-->|<script\b/gi)].find(([text]) => !text.startsWith("<!--"));
  if (early && first) return html.slice(0, first.index) + early + devPage(html.slice(first.index), tag);
  // Search the original text. A change of case can change its length.
  const at = [...html.matchAll(/<\/body>/gi)].at(-1)?.index ?? -1;
  return at < 0 ? html + early + tag : html.slice(0, at) + early + tag + html.slice(at);
}

/**
 * Keep the first page errors until the overlay loads. This classic script runs before the game. The
 * buffer has room for repeats, which the overlay drops. The overlay takes the events and removes the
 * listeners and the buffer, so the page does not hold the thrown values.
 */
const earlyErrors =
  `<script>{const events=[],keep=e=>{if(events.length<${maxPageErrors * 20}&&(e.target===window||e.target.tagName==="SCRIPT")` +
  `&&(!e.filename||e.filename.startsWith(location.origin+"/")))events.push(e)};` +
  `addEventListener("error",keep,true);addEventListener("unhandledrejection",keep);` +
  `window.simwrenDevErrors={events,stop(){removeEventListener("error",keep,true);removeEventListener("unhandledrejection",keep);delete window.simwrenDevErrors}}}</script>`;

/** The inline scripts that run before the first script of the page. */
export const earlyScripts = earlyErrors + tabSeat;

/**
 * Serve one room on loopback, rebuild after each saved change and replace the room after a
 * successful build. A failed build keeps the previous room. The caller owns shutdown.
 */
export async function startWatchHost(initial: Project, port: number, options: WatchOptions) {
  const modules = fileURLToPath(new URL("./", import.meta.resolve("simwren/project")));
  const watching = options.watch ?? true;
  let project = initial;
  /** The latest match of each room. A new roster replaces it and a new room starts without one. */
  const recorders = new WeakMap<Server, MatchRecorder>();
  /** The server of the current room, or undefined until the first room starts. */
  let current: Server | undefined;
  const keepMatch = options.keepMatch === true && options.overlay !== false;
  const seats = options.overlay === false ? undefined : seatMemory();
  const keeper = keepMatch && seats ? matchKeeper(seats, matchChanged, options.keepWaitMs) : undefined;
  const devtools = createDevTools({
    slots: () => current && slotsOf(current),
    reportsTraffic: () => current !== undefined && canReportTraffic(current),
    seats: options.overlay !== false,
    replay: trace => options.replay(project, trace),
    liveMatch: () => ({
      gameId: project.gameId,
      rulesRevision: project.rulesRevision,
      supported: canRecordMatch(host.server),
      match: recorders.get(host.server)?.open(),
    }),
    clientFailed(error, nextStep) {
      const place = pagePlace(error);
      options.report({
        ok: false,
        code: "client",
        reason: "The page has an error.",
        nextStep,
        // Each part is one line with a label, so page text cannot imitate another message.
        diagnostics: [
          `Page error: ${error.message}`,
          ...(place ? [`    at ${place}`] : []),
          ...(error.source ? [`    > ${error.source}`] : []),
        ].join("\n"),
      });
    },
    modules,
    watching,
    lag: options.lag,
    keepsMatch: () => keeper !== undefined && current !== undefined && matchOf(current) !== undefined,
    ...(keepMatch
      ? {
          restart() {
            keeper?.forget();
            return matchOf(host.server)?.restart() ?? false;
          },
        }
      : {}),
  });
  function matchChanged(change: MatchChange) {
    const error = change.kept || change.error === undefined ? undefined : errorDetail(change.error);
    const next = change.kept
      ? change
      : { kept: false as const, reason: change.reason, ...(error ? { message: error } : {}) };
    devtools.matchChanged(next);
    options.matchChanged?.(matchText(next), error);
  }
  const { boot } = devtools.status();
  /** Each room has its own delays, so a replaced room can close at once. */
  const newLag = () => (options.lag?.lag ? createLag(options.lag) : undefined);
  let lag = newLag();
  /** Errors that project code threw outside a callback since the last reload, so stderr shows each one once. */
  const lateErrors = new Set<string>();
  /** All of them since the start. A timer of an earlier build can repeat its error after each reload. */
  const seenErrors = new Set<string>();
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
    seats?.readKey(req);
    // Page loads and developer events keep their speed.
    const player = lag && req.url?.split("?", 1)[0] === "/play" ? lag.wrap(socket, head) : socket;
    if (!host.server.emit("upgrade", req, player, head)) socket.destroy();
  });

  function room(next: Project, stamp: number, client: ClientModules) {
    const html = readFileSync("index.html", "utf8");
    const tag = `<script type="module" src="${devPrefix}devtools/overlay.js" data-simwren-boot="${boot}" data-simwren-generation="${stamp}"></script>`;
    const created = next.createHost({
      ...singleRoomFiles(client),
      "/": [
        "text/html",
        new TextEncoder().encode(options.overlay === false ? html : devPage(html, tag, earlyScripts)),
      ],
    });
    try {
      if (options.bots) fillSeats(created.server, next.bots);
    } catch (error) {
      // This room never opens. Stop its timer.
      created.sockets.close();
      created.server.close();
      throw error;
    }
    requireLocalHost(created.server, front);
    if (seats) chooseSeats(created.server, seats.choose);
    /** An error in the recorder must never stop the match. */
    function recording(action: () => void) {
      try {
        action();
      } catch {
        recorders.set(created.server, failedRecorder);
      }
    }
    observeSteps(created.server, {
      step: (ms, publishMs, tick) => devtools.recordStep(ms, publishMs, tick),
      idle: () => devtools.idle(),
      rosterChanged() {
        // The players of a replaced room leave after the new room starts.
        if (current === created.server) devtools.rosterChanged();
      },
      matchReset: () => void recorders.delete(created.server),
      published: (slot, bytes) => {
        if (current === created.server) devtools.recordSnapshot(slot, bytes);
      },
      matchStarted: (state, tickMs, tick) =>
        recording(() => recorders.set(created.server, recordMatch(state, tickMs, { from: tick }))),
      matchStepped: (inputs, state) => recording(() => recorders.get(created.server)?.record(inputs, state)),
      failed(reason, error) {
        // A replaced room can fail while it closes. Its error says nothing about the current rules.
        if (host !== created) return;
        const failure = {
          ok: false as const,
          code: "room",
          reason,
          nextStep: watching
            ? "Fix the game code and save it to start a new match."
            : "Fix the game code and restart dev.",
        };
        const message = errorDetail(error);
        devtools.roomFailed({ ...failure, message });
        options.report({ ...failure, diagnostics: message });
      },
    });
    return created;
  }

  function retire(old: typeof host, code: number, reason: string) {
    lag?.end();
    old.sockets.close();
    for (const peer of old.sockets.clients) peer.close(code, reason);
    // The room clears its tick timer when its server closes. The front server owns the port.
    old.server.close();
    setTimeout(() => {
      for (const peer of old.sockets.clients) peer.terminate();
    }, 1000).unref();
  }

  let host: ReturnType<typeof room>;
  try {
    host = room(project, 1, options.client ?? noModules);
    current = host.server;
  } catch (error) {
    devtools.close();
    throw error;
  }
  const stopReload = startReload(
    options,
    devtools,
    () => project,
    readClientImports,
    (next, generation, client) => {
      const created = room(next, generation, client);
      const old = host;
      project = next;
      host = created;
      current = created.server;
      const tabs = seats?.reserve();
      // Read the old match before its players leave.
      const reason = tabs && keeper?.move(old.server, created.server, tabs, generation);
      retire(old, 1012, "Reloading");
      lag = newLag();
      lateErrors.clear();
      return () => {
        if (reason) matchChanged({ kept: false, reason });
      };
    },
    (error, running) => {
      const message = errorDetail(error);
      const live = running && !stopping;
      const failure = {
        ok: false as const,
        code: "project",
        reason: `Project code threw an error outside a game callback.${running ? "" : " It can belong to another build."}`,
        nextStep: `Handle the error or await the promise, then ${watching && live ? "save" : "restart dev"}.`,
      };
      // A stopped match matters more.
      if (live && devtools.status().room.ok) devtools.roomFailed({ ...failure, message });
      // A timer can throw again and again, also after a stop.
      if ((live ? lateErrors : seenErrors).has(message) || lateErrors.size >= maxLateErrors) return;
      lateErrors.add(message);
      seenErrors.add(message);
      options.report({ ...failure, diagnostics: message });
    },
  );
  let stopping: Promise<void> | undefined;
  function close() {
    stopping ??= shutdown();
    return stopping;
  }

  try {
    front.listen(port, "127.0.0.1");
    await once(front, "listening");
  } catch (error) {
    await close();
    throw error;
  }
  const bound = front.address();
  if (!bound || typeof bound === "string") throw new Error("No TCP address.");

  async function shutdown() {
    const compiler = stopReload();
    // Many earlier errors must not hide a new one, such as a failed final save.
    lateErrors.clear();
    devtools.close();
    const done = front.listening ? once(front, "close") : Promise.resolve();
    front.close();
    retire(host, 1001, "Server stopped");
    front.closeIdleConnections();
    const timeout = setTimeout(() => front.closeAllConnections(), 1000);
    try {
      await Promise.all([done, compiler]);
    } finally {
      clearTimeout(timeout);
    }
  }

  return { port: bound.port, close, status: devtools.status };
}
