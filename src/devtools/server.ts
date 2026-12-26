import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { join } from "node:path";
import { type WebSocket, WebSocketServer } from "ws";
import { changedFields } from "../testing/timeline.ts";
import { type Trace, TraceValidationError, validateTrace } from "../testing/trace.ts";
import { maxTraceBytes } from "../trace-file.ts";
import {
  type Build,
  type DevStatus,
  maxReportBytes,
  oneLine,
  type PageError,
  pageErrorLimits,
  pageErrorStep,
  type Simulation,
  type Step,
  stepSummary,
  trafficMeter,
} from "./model.ts";
import type { Lag } from "./lag.ts";
import { type RecordedMatch, recordedTrace } from "./recording.ts";

/** Every developer route starts with this prefix. Only `simwren dev` serves it. */
export const devPrefix = "/simwren-dev/";

export type BuildStatus =
  | { ok: true }
  | {
      ok: false;
      code: string;
      reason: string;
      nextStep: string;
      /** Project-relative path of the first located compiler error. */
      file?: string;
      line?: number;
      column?: number;
      message?: string;
    };

type Failure = { ok: false; code: string; reason: string; nextStep: string; [field: string]: unknown };

/** Keep about 30 seconds of steps at an 8 Hz tick. */
const window = 240;
/** Keep a few open traces, so each debugger tab and agent keeps its own. */
const maxTraces = 4;
/** One socket per tab. More than this is a leak, not a developer. */
const maxSockets = 32;
/** Drop a socket that stops reading instead of buffering status for it. */
const maxBuffered = 64 * 1024;
/** Report this many different page errors for each build. A page can send more, but nobody reads them. */
const maxClientErrors = 20;

/** Browser modules under `dist/src` that the dev host serves at the same relative path. */
export const browserModules = [
  "devtools/overlay.js",
  "devtools/debugger.js",
  "devtools/model.js",
  "devtools/seats.js",
  "testing/trace.js",
];

/** The current match of the room, for a host that can record one. */
export interface LiveMatch {
  readonly gameId: string;
  readonly rulesRevision: string;
  /** False when the host of the project cannot report its steps. */
  readonly supported: boolean;
  /** Undefined until the first player joins. */
  readonly match: RecordedMatch | { readonly stopped: string } | undefined;
}

/** An open trace. The ticks of a live match stay as text until a request needs them. */
interface OpenTrace {
  readonly ticks: number;
  /** Tick 0 has no inputs. */
  at(tick: number): { inputs: readonly unknown[] | null; state: unknown };
  trace(): Trace;
  /** The match tick of tick 0, for a live match only. */
  readonly startTick?: number;
}

function openFile(trace: Trace): OpenTrace {
  return {
    ticks: trace.steps.length,
    at(tick) {
      const step = trace.steps[tick - 1];
      return step
        ? { inputs: step.inputs, state: step.expectedState }
        : { inputs: null, state: trace.initialState };
    },
    trace: () => trace,
  };
}

function openMatch(match: RecordedMatch, project: LiveMatch): OpenTrace {
  return {
    ticks: match.steps.length,
    at(tick) {
      const step = match.steps[tick - 1];
      return step
        ? { inputs: JSON.parse(step.inputs), state: JSON.parse(step.state) }
        : { inputs: null, state: JSON.parse(match.initialState) };
    },
    trace: () => recordedTrace(match, project),
    startTick: match.startTick,
  };
}

function failure(code: string, reason: string, nextStep: string): Failure {
  return { ok: false, code, reason, nextStep };
}

function isContainer(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/** Check a page error again, because any script on the page can send one. */
function clientError(value: Record<string, unknown>): PageError | undefined {
  const text = (key: keyof typeof pageErrorLimits) => {
    const field = value[key];
    return typeof field === "string" ? oneLine(field, pageErrorLimits[key]) : "";
  };
  const place = (key: string) => {
    const field = value[key];
    return Number.isSafeInteger(field) && Number(field) > 0 ? Number(field) : undefined;
  };
  const [message, file, source] = [text("message"), text("file"), text("source")];
  const line = file ? place("line") : undefined;
  const column = line ? place("column") : undefined;
  if (!message) return undefined;
  return {
    message,
    ...(file ? { file } : {}),
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
    ...(source ? { source } : {}),
  };
}

const page = (title: string, script: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Simwren ${title}</title>
<link rel="icon" href="data:,">
<script type="module" src="${devPrefix}devtools/${script}"></script>
</head>
<body>
<noscript>Enable JavaScript to use the ${title}.</noscript>
</body>
</html>
`;
const pagePolicy =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

/**
 * Accept a developer request only from the dev page itself or a tool without a browser.
 * The caller checks the Host header first.
 */
export function sameOrigin(req: IncomingMessage) {
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  const { origin, host } = req.headers;
  return origin === undefined || origin === `http://${host}`;
}

/**
 * Accept a top-level load of a developer page from any site, such as a link in another app.
 * The page loads its script and data with same-origin requests, which `sameOrigin` checks.
 */
export function pageNavigation(req: IncomingMessage) {
  const { headers } = req;
  return (
    req.method === "GET" &&
    [`${devPrefix}debugger`, `${devPrefix}seats`].includes(req.url?.split("?")[0] ?? "") &&
    headers["sec-fetch-mode"] === "navigate" &&
    headers["sec-fetch-dest"] === "document"
  );
}

/**
 * Serve developer diagnostics and the replay debugger on a loopback dev host.
 * The caller checks the Host header first. Traces stay in this process and never reach players.
 */
export function createDevTools(options: {
  /** Replay with the current rules. Return the same JSON as `simwren replay --json`. */
  replay(trace: Trace): Promise<Record<string, unknown>>;
  /** Read the recording of the current match. */
  liveMatch?(): LiveMatch;
  /** Print a page error. Each different one arrives once for each build. */
  clientFailed?(error: PageError, nextStep: string): void;
  /** The `dist/src` directory of the SDK, which holds the browser modules. */
  modules: string;
  /** False when `simwren dev --no-watch` started the host. */
  watching?: boolean;
  /** True when a reload can keep the match of the current room. */
  keepsMatch?(): boolean;
  /** Start a new match for the same players. Return false if the room cannot. */
  restart?(): boolean;
  /** The delay of the player connections. */
  lag?: Lag;
  /** True when the current room reports its snapshots. */
  reportsTraffic?(): boolean;
  /** The number of seats in the current room, if its host reports it. */
  slots?(): number | undefined;
  /** False when the game page has no inline scripts, so the seats page cannot work. */
  seats?: boolean;
}) {
  const boot = randomUUID();
  let generation = 1;
  let attempt = 1;
  let building = false;
  let changed: string[] = [];
  let watch: Build = { ok: true };
  let build: BuildStatus = { ok: true };
  let room: Build = { ok: true };
  let client: Build | undefined;
  let match: DevStatus["match"];
  const clientErrors = new Set<string>();
  const traces = new Map<string, OpenTrace>();
  let steps: Step[] = [];
  let gap = false;
  let total = 0;
  const traffic = trafficMeter();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });

  const simulation = (): Simulation => ({
    ...stepSummary(steps, total),
    ...(options.reportsTraffic?.() ? { traffic: traffic.summary(performance.now()) } : {}),
  });
  const slots = () => {
    const count = options.slots?.();
    return count === undefined ? {} : { slots: count };
  };
  const status = (): DevStatus => ({
    ok: true,
    boot,
    generation,
    attempt,
    building,
    changed,
    watching: options.watching ?? true,
    watch,
    build,
    room,
    ...(client ? { client } : {}),
    simulation: simulation(),
    ...options.lag,
    ...(options.keepsMatch?.() ? { keepMatch: true as const } : {}),
    ...(match ? { match } : {}),
    ...slots(),
  });

  function send(type: string, data: object) {
    const message = JSON.stringify({ type, ...data });
    for (const socket of sockets.clients) {
      if (socket.bufferedAmount > maxBuffered) socket.terminate();
      else socket.send(message);
    }
  }
  const publish = () => send("status", status());

  let published = JSON.stringify(simulation());
  // Push step timing and traffic at most once per second, and only after a change.
  const timer = setInterval(() => {
    const data = simulation();
    const text = JSON.stringify(data);
    if (published === text) return;
    published = text;
    send("simulation", data);
  }, 1000);
  timer.unref();

  function json(res: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}) {
    res.writeHead(code, {
      ...securityHeaders,
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(JSON.stringify(body));
  }

  function file(res: ServerResponse, type: string, body: string | Buffer, policy?: string) {
    res.writeHead(200, {
      ...securityHeaders,
      "Content-Type": `${type}; charset=utf-8`,
      ...(policy ? { "Content-Security-Policy": policy } : {}),
    });
    res.end(body);
  }

  /** Read a JSON body. On failure the response is sent and the result is undefined. */
  function readJson(
    req: IncomingMessage,
    res: ServerResponse,
    limit = maxTraceBytes,
    tooLarge = failure("read", "Trace exceeds 16 MiB.", "Use a shorter match trace."),
  ) {
    // A JSON content type forces a CORS preflight, which this host never approves.
    const type = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") {
      json(
        res,
        403,
        failure("request", "Rejected a request without a JSON body.", "Open the debugger page itself."),
      );
      return Promise.resolve(undefined);
    }
    return new Promise<{ value: unknown; bytes: Buffer } | undefined>(resolve => {
      const chunks: Buffer[] = [];
      let size = 0;
      const data = (chunk: Buffer) => {
        size += chunk.length;
        if (size <= limit) return void chunks.push(chunk);
        // Answer first, then close, so the client reads the 413 before the reset.
        req.off("data", data).off("end", end);
        req.pause();
        res.on("finish", () => req.destroy());
        json(res, 413, tooLarge, { Connection: "close" });
        resolve(undefined);
      };
      const end = () => {
        const bytes = Buffer.concat(chunks);
        try {
          resolve({ value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), bytes });
        } catch {
          json(
            res,
            400,
            failure("json", "Invalid JSON in the request.", "Choose a complete UTF-8 JSON trace."),
          );
          resolve(undefined);
        }
      };
      req.on("data", data).on("end", end);
      req.on("error", () => resolve(undefined));
    });
  }

  function keepTrace(id: string, trace: OpenTrace) {
    traces.delete(id);
    traces.set(id, trace);
    for (const old of traces.keys()) if (traces.size > maxTraces) traces.delete(old);
  }

  /** Open a copy of the current match. The match goes on and the copy keeps its ticks. */
  function openLive() {
    const live = options.liveMatch?.();
    if (!live?.supported) {
      return failure(
        "recording",
        "The host of this project does not record matches.",
        "Use createHost from the current SDK in simwren.ts, or open a trace file.",
      );
    }
    const { match, gameId, rulesRevision } = live;
    // An error outside a game callback does not stop the match.
    const failed = room.ok || room.code === "project" ? undefined : room;
    if (!match && failed) {
      const cause = [failed.reason, failed.message].filter(Boolean).join(" ");
      return failure("room", `The match did not start. ${cause}`, failed.nextStep ?? "");
    }
    if (!match) {
      return failure("recording", "No match has started.", "Open the game page and play, then try again.");
    }
    if (!("steps" in match)) {
      return failure(
        "recording",
        match.stopped,
        "Keep the state and the inputs plain JSON and small, or open a trace file.",
      );
    }
    keepTrace(match.id, openMatch(match, live));
    return {
      ok: true,
      trace: match.id,
      gameId,
      rulesRevision,
      ticks: match.steps.length,
      startTick: match.startTick,
      ...(match.keptTick === undefined ? {} : { keptTick: match.keptTick }),
      ...(match.stopped === undefined ? {} : { stopped: match.stopped }),
      ...(failed && { failed: { reason: failed.reason, message: failed.message } }),
    };
  }

  /** Keep and print a new error of the current page. Return false for an old build or a repeat. */
  function recordClientError(from: Record<string, unknown>, error: PageError) {
    if (from.boot !== boot || from.generation !== generation) return false;
    const key = JSON.stringify([error.message, error.file, error.line, error.column]);
    if (clientErrors.size >= maxClientErrors || clientErrors.has(key)) return false;
    clientErrors.add(key);
    const nextStep = pageErrorStep(options.watching ?? true);
    if (!client) {
      client = { ok: false, code: "client", reason: "The page has an error.", nextStep, ...error };
      publish();
    }
    options.clientFailed?.(error, nextStep);
    return true;
  }

  function openTrace(res: ServerResponse, id: unknown) {
    if (typeof id !== "string" || !id) {
      json(res, 400, failure("usage", "Missing trace id.", "Send the id that POST trace returned."));
      return undefined;
    }
    const trace = traces.get(id);
    if (!trace) {
      json(
        res,
        409,
        failure(
          "trace",
          "That trace is not open.",
          "Open the trace or the match again. The host keeps four.",
        ),
      );
      return undefined;
    }
    // Most recently used last, so the oldest trace closes first.
    traces.delete(id);
    traces.set(id, trace);
    return trace;
  }

  async function route(req: IncomingMessage, res: ServerResponse, url: URL) {
    const path = url.pathname.slice(devPrefix.length);
    const method = req.method ?? "GET";
    const absent = options.seats === false && (path === "seats" || path === "devtools/seats.js");
    if (method === "GET" && !absent && browserModules.includes(path)) {
      return file(res, "text/javascript", readFileSync(join(options.modules, path)));
    }
    if (method === "GET" && path === "debugger") {
      return file(res, "text/html", page("replay debugger", "debugger.js"), pagePolicy);
    }
    if (method === "GET" && !absent && path === "seats") {
      return file(res, "text/html", page("seats page", "seats.js"), `${pagePolicy}; frame-src 'self'`);
    }
    if (method === "GET" && path === "status") return json(res, 200, status());
    if (method === "GET" && path === "events") {
      return json(
        res,
        426,
        failure("request", "Events use a WebSocket.", `Connect a WebSocket to ${devPrefix}events.`),
        { Upgrade: "websocket" },
      );
    }
    if (method === "POST" && path === "trace") {
      const body = await readJson(req, res);
      if (body === undefined) return;
      const { value, bytes } = body;
      try {
        validateTrace(value);
      } catch (error) {
        if (!(error instanceof TraceValidationError)) throw error;
        return json(res, 400, {
          ...failure("trace", `${error.message}.`, "Use a valid version 1 trace."),
          path: error.path,
        });
      }
      const id = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
      keepTrace(id, openFile(value));
      const { gameId, rulesRevision } = value;
      return json(res, 200, {
        ok: true,
        trace: id,
        gameId,
        rulesRevision,
        ticks: value.steps.length,
        ...(value.restored ? { restored: true } : {}),
      });
    }
    if (path === "client-error" && method === "POST") {
      const body = await readJson(
        req,
        res,
        maxReportBytes,
        failure("read", "Page error exceeds 4 KiB.", "Send a shorter message."),
      );
      if (body === undefined) return;
      const value = isContainer(body.value) ? body.value : {};
      const error = clientError(value);
      if (!error) {
        return json(res, 400, failure("request", "Missing error message.", "Send the message as text."));
      }
      return json(res, 200, { ok: true, recorded: recordClientError(value, error) });
    }
    if (path === "live" && method === "POST") {
      if ((await readJson(req, res)) === undefined) return;
      return json(res, 200, openLive());
    }
    if (path === "restart" && method === "POST" && options.restart) {
      if ((await readJson(req, res)) === undefined) return;
      if (!options.restart()) {
        return json(
          res,
          200,
          failure("room", "The match cannot restart.", "Fix the game code and save it to start a new match."),
        );
      }
      match = undefined;
      publish();
      return json(res, 200, { ok: true });
    }
    if (path === "tick" && method === "GET") {
      const trace = openTrace(res, url.searchParams.get("trace"));
      if (!trace) return;
      const value = url.searchParams.get("n") ?? "";
      const tick = Number(value);
      if (!/^\d+$/.test(value) || tick > trace.ticks) {
        return json(
          res,
          400,
          failure("usage", `Cannot inspect tick ${value}.`, `Choose a tick from 0 to ${trace.ticks}.`),
        );
      }
      const { inputs, state } = trace.at(tick);
      const changes = tick
        ? changedFields(trace.at(tick - 1).state, state, 201).map(change => change.path)
        : [];
      return json(res, 200, {
        ok: true,
        tick,
        inputs,
        expectedState: state,
        changes: changes.slice(0, 200),
        ...(changes.length > 200 ? { changesTruncated: true } : {}),
      });
    }
    if (path === "replay" && method === "POST") {
      const body = await readJson(req, res);
      if (body === undefined) return;
      const trace = openTrace(res, isContainer(body.value) ? body.value.trace : undefined);
      if (!trace) return;
      const ran = { boot, generation, buildOk: build.ok };
      const result = await options.replay(trace.trace());
      // The CLI note explains saved progress. A live match only starts from its recorded state.
      if (trace.startTick !== undefined) delete result.note;
      return json(res, 200, { ...result, ran });
    }
    json(res, 404, failure("route", "Unknown developer route.", `Open ${devPrefix}debugger.`));
  }

  return {
    /** Return true when the request belongs to the developer routes. */
    handle(req: IncomingMessage, res: ServerResponse) {
      // Check the raw prefix first. A path like "//" is not a valid relative URL.
      if (!req.url?.startsWith(devPrefix)) return false;
      if (!sameOrigin(req) && !pageNavigation(req)) {
        json(res, 403, failure("request", "Rejected a cross-origin request.", "Open the dev page itself."));
        return true;
      }
      let url: URL;
      try {
        url = new URL(req.url, "http://localhost");
      } catch {
        json(res, 400, failure("request", "Invalid request path.", `Open ${devPrefix}debugger.`));
        return true;
      }
      route(req, res, url).catch(() => {
        if (!res.headersSent) {
          json(
            res,
            500,
            failure("game", "Cannot load or run the game.", "Check the game rules, then retry."),
          );
        } else res.destroy();
      });
      return true;
    },
    /** Return true when the upgrade belongs to the developer routes. The caller checks the Host header. */
    upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
      if (!req.url?.startsWith(devPrefix)) return false;
      const refuse = (code: string) => {
        socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        socket.destroy();
      };
      if (req.url !== `${devPrefix}events`) refuse("404 Not Found");
      else if (!sameOrigin(req)) refuse("403 Forbidden");
      else if (sockets.clients.size >= maxSockets) refuse("503 Service Unavailable");
      else {
        sockets.handleUpgrade(req, socket, head, (client: WebSocket) => {
          // A message over maxPayload arrives as an error. Without a listener it stops the process.
          client.on("error", () => client.terminate());
          client.on("message", () => client.close(1003, "Send nothing"));
          client.send(JSON.stringify({ type: "status", ...status() }));
        });
      }
      return true;
    },
    /** A build started. `changed` lists the files that started it. */
    building(next: number, files: string[]) {
      attempt = next;
      building = true;
      changed = files;
      publish();
    },
    /** A new build replaces the room. Step timing restarts with it. */
    reloaded(next: number) {
      generation = next;
      building = false;
      build = room = { ok: true };
      client = undefined;
      match = undefined;
      clientErrors.clear();
      steps = [];
      total = 0;
      traffic.reset();
      published = JSON.stringify(simulation());
      publish();
    },
    failed(next: BuildStatus) {
      building = false;
      build = next;
      publish();
    },
    /** A game callback threw, so the current room stopped, or other project code threw. The next build that works clears it. */
    roomFailed(next: Build) {
      room = next;
      publish();
    },
    /** The match went on after a reload, or a new one replaced it. */
    matchChanged(next: DevStatus["match"]) {
      match = next;
      publish();
    },
    /** The watcher stopped, so saved edits no longer rebuild, or `{ ok: true }` after it recovers. */
    watchFailed(next: Build) {
      watch = next;
      publish();
    },
    recordStep(ms: number, publishMs: number, tick: number) {
      steps.push({ tick, ms, publishMs, at: performance.now(), ...(gap ? { gap: true } : {}) });
      gap = false;
      if (steps.length > window) steps.shift();
      total++;
    },
    /** The room sent one snapshot to one player. */
    recordSnapshot(slot: number, bytes: number) {
      traffic.sent(slot, bytes, performance.now());
    },
    /** A player joined or left, so each rate starts again. */
    rosterChanged() {
      traffic.reset();
    },
    /** The room skipped a tick because it waits for players. */
    idle() {
      gap = true;
    },
    status,
    close() {
      clearInterval(timer);
      for (const socket of sockets.clients) socket.close(1001, "Server stopped");
      sockets.close();
      setTimeout(() => {
        for (const socket of sockets.clients) socket.terminate();
      }, 1000).unref();
    },
  };
}
