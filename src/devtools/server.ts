import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { inspectTick } from "../testing/replay.ts";
import { type Trace, TraceValidationError, validateTrace } from "../testing/trace.ts";
import { maxTraceBytes } from "../trace-file.ts";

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

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

function failure(code: string, reason: string, nextStep: string): Failure {
  return { ok: false, code, reason, nextStep };
}

function isContainer(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/** List leaf paths that differ between two JSON values, in the path format of replay. */
export function changedPaths(before: unknown, after: unknown, limit = 200, path = "$", out: string[] = []) {
  if (out.length >= limit || Object.is(before, after)) return out;
  if (!isContainer(before) || !isContainer(after) || Array.isArray(before) !== Array.isArray(after)) {
    out.push(path);
    return out;
  }
  const keys = Array.isArray(after)
    ? Object.keys(Array.isArray(before) && before.length >= after.length ? before : after)
    : [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  for (const key of keys) {
    const field = /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
    changedPaths(
      before[key],
      after[key],
      limit,
      Array.isArray(after) ? `${path}[${key}]` : path + field,
      out,
    );
  }
  return out;
}

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Simwren replay debugger</title>
<link rel="icon" href="data:,">
<script type="module" src="${devPrefix}debugger.js"></script>
</head>
<body>
<noscript>Enable JavaScript to use the replay debugger.</noscript>
</body>
</html>
`;

const securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

/**
 * Serve developer diagnostics and the replay debugger on a loopback dev host.
 * The caller checks the Host header first. Traces stay in this process and never reach players.
 */
export function createDevTools(options: {
  /** Replay with the current rules. Return the same JSON as `simwren replay --json`. */
  replay(trace: Trace): Promise<Record<string, unknown>>;
  /** Browser scripts for the game overlay and the debugger page. */
  scripts: { overlay: string; debugger: string };
}) {
  let generation = 1;
  let build: BuildStatus = { ok: true };
  let trace: Trace | undefined;
  let steps: { tick: number; ms: number; at: number }[] = [];
  let total = 0;
  let published = 0;
  const streams = new Set<ServerResponse>();

  function simulation() {
    const times = steps.map(step => step.ms);
    const gaps = steps.slice(1).map((step, index) => step.at - (steps[index]?.at ?? step.at));
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    const slowest = [...steps]
      .sort((a, b) => b.ms - a.ms || a.tick - b.tick)
      .slice(0, 5)
      .map(({ tick, ms }) => ({ tick, ms: round(ms) }));
    return {
      steps: total,
      sampled: steps.length,
      lastMs: round(steps.at(-1)?.ms ?? 0),
      meanMs: round(times.length ? sum(times) / times.length : 0),
      maxMs: round(Math.max(0, ...times)),
      intervalMs: round(gaps.length ? sum(gaps) / gaps.length : 0),
      slowest,
    };
  }

  function send(event: string, data: unknown) {
    const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const stream of streams) stream.write(message);
  }

  const status = () => ({ ok: true, generation, build, simulation: simulation() });

  // Push step timing at most once per second, and only after new steps.
  const timer = setInterval(() => {
    if (published === total) return;
    published = total;
    send("simulation", simulation());
  }, 1000);
  timer.unref();

  function json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { ...securityHeaders, "Content-Type": "application/json; charset=utf-8" });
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

  async function readJson(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    // A JSON content type forces a CORS preflight, which this host never approves.
    const type = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
    const { origin, host } = req.headers;
    if (type !== "application/json" || (origin && origin !== `http://${host}`)) {
      json(
        res,
        403,
        failure("request", "Rejected a cross-origin request.", "Open the debugger page itself."),
      );
      return undefined;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxTraceBytes) {
        json(res, 413, failure("read", "Trace exceeds 16 MiB.", "Use a shorter match trace."));
        req.destroy();
        return undefined;
      }
      chunks.push(chunk);
    }
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    } catch {
      json(res, 400, failure("json", "Invalid JSON in the trace.", "Choose a complete UTF-8 JSON trace."));
      return undefined;
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse, url: URL) {
    const path = url.pathname.slice(devPrefix.length);
    const method = req.method ?? "GET";
    if (method === "GET" && path === "overlay.js") {
      return file(res, "text/javascript", readFileSync(options.scripts.overlay));
    }
    if (method === "GET" && path === "debugger.js") {
      return file(res, "text/javascript", readFileSync(options.scripts.debugger));
    }
    if (method === "GET" && path === "debugger") {
      const policy =
        "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
      return file(res, "text/html", page, policy);
    }
    if (method === "GET" && path === "status") return json(res, 200, status());
    if (method === "GET" && path === "events") {
      res.writeHead(200, { ...securityHeaders, "Content-Type": "text/event-stream; charset=utf-8" });
      res.write(`event: status\ndata: ${JSON.stringify(status())}\n\n`);
      streams.add(res);
      res.on("close", () => streams.delete(res));
      return;
    }
    if (method === "POST" && path === "trace") {
      const value = await readJson(req, res);
      if (value === undefined) return;
      try {
        validateTrace(value);
      } catch (error) {
        if (!(error instanceof TraceValidationError)) throw error;
        return json(res, 400, {
          ...failure("trace", `${error.message}.`, "Use a valid version 1 trace."),
          path: error.path,
        });
      }
      trace = value;
      const { gameId, rulesRevision } = value;
      return json(res, 200, {
        ok: true,
        gameId,
        rulesRevision,
        ticks: value.steps.length,
        ...(value.restored ? { restored: true } : {}),
      });
    }
    if (path === "tick" && method === "GET") {
      if (!trace) return json(res, 409, failure("trace", "No trace is open.", "Open a trace file first."));
      const value = url.searchParams.get("n") ?? "";
      const tick = Number(value);
      if (!/^\d+$/.test(value) || tick > trace.steps.length) {
        return json(
          res,
          400,
          failure("usage", `Cannot inspect tick ${value}.`, `Choose a tick from 0 to ${trace.steps.length}.`),
        );
      }
      const inspected = inspectTick(trace, tick);
      const before = tick ? inspectTick(trace, tick - 1).expectedState : inspected.expectedState;
      return json(res, 200, {
        ok: true,
        ...inspected,
        changes: changedPaths(before, inspected.expectedState),
      });
    }
    if (path === "replay" && method === "POST") {
      if ((await readJson(req, res)) === undefined) return;
      if (!trace) return json(res, 409, failure("trace", "No trace is open.", "Open a trace file first."));
      return json(res, 200, await options.replay(trace));
    }
    json(res, 404, failure("route", "Unknown developer route.", `Open ${devPrefix}debugger.`));
  }

  return {
    /** Return true when the request belongs to the developer routes. */
    handle(req: IncomingMessage, res: ServerResponse) {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!url.pathname.startsWith(devPrefix)) return false;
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
    /** A new build replaces the room. Step timing restarts with it. */
    reloaded(next: number) {
      generation = next;
      build = { ok: true };
      steps = [];
      total = published = 0;
      send("status", status());
    },
    failed(next: BuildStatus) {
      build = next;
      send("status", status());
    },
    recordStep(ms: number, tick: number) {
      steps.push({ tick, ms, at: performance.now() });
      if (steps.length > window) steps.shift();
      total++;
    },
    status,
    close() {
      clearInterval(timer);
      for (const stream of streams) stream.end();
      streams.clear();
    },
  };
}
