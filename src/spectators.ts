import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { admitSocket, limitMessages, maxFragments } from "./server.ts";
import type { RoomCapture } from "./server/match.ts";

export interface SpectatorOptions<State> {
  limit: number;
  cameras: number;
  history: number;
  delayTicks?: number;
  heartbeatMs?: number;
  /** Return allowed camera indices in preference order, or deny with null. */
  admit(request: IncomingMessage): readonly number[] | null;
  /** Explicit spectator allowlist. Never use a player's private view by default. */
  project(state: State, camera: number): unknown;
}

/** Attach /watch to a dedicated HTTP server. Supply the result as attachRoom's capture hook. */
export function attachSpectators<State>(server: Server, options: SpectatorOptions<State>) {
  const { limit, cameras, history, delayTicks = 0, heartbeatMs = 30000, admit, project } = options;
  if (
    ![limit, cameras, history, delayTicks, heartbeatMs].every(Number.isSafeInteger) ||
    heartbeatMs < 1 ||
    heartbeatMs > 2147483647 ||
    limit < 0 ||
    cameras < 1 ||
    history <= delayTicks ||
    delayTicks < 0
  )
    throw new RangeError(
      "Use heartbeatMs from 1 to 2147483647, nonnegative integer limits, positive cameras and history above delayTicks.",
    );
  const sockets: WebSocketServer = new WebSocketServer({
    server,
    path: "/watch",
    maxPayload: 1024,
    maxFragments,
    // Bound denied upgrades that have not completed their close handshake.
    verifyClient: (): boolean => sockets.clients.size < limit + 8,
  });
  // ws mirrors HTTP errors. The caller handles them on its own HTTP server.
  sockets.on("error", () => {});
  const pending = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (pending.has(socket)) {
        // After a stall, a pong can still be unread. Read the sockets once before the decision.
        setImmediate(() => {
          if (pending.has(socket)) socket.terminate();
        });
      } else if (socket.readyState === WebSocket.OPEN) {
        pending.add(socket);
        socket.ping();
      }
    }
  }, heartbeatMs);
  heartbeat.unref();
  let stopped = false;
  interface Viewer {
    allowed: Set<number>;
    camera: number;
    live: boolean;
    /** The highlight on its way and the bytes that it queued. */
    clip?: { bytes: number } | undefined;
    /** The highlight held back a live frame. */
    behind: boolean;
  }
  const viewers = new Map<WebSocket, Viewer>();
  /** The JSON text of each camera's view by tick. */
  const frames = new Map<number, string[]>();
  /** The live message of each camera at the current tick. Its viewers share the bytes. */
  const latest = new Map<number, Buffer>();
  let tick = -1;
  let generation = 0;

  function send(socket: WebSocket, message: string | Buffer, done?: (error?: Error) => void) {
    if (socket.readyState !== WebSocket.OPEN) return;
    // A highlight does not make its viewer slow. Everything behind it still does.
    if (socket.bufferedAmount > 65536 + (viewers.get(socket)?.clip?.bytes ?? 0)) return socket.terminate();
    // A buffer would go out as a binary message.
    socket.send(message, { binary: false }, done);
  }
  /** The fields of one visible frame as JSON text. The stored view goes in as it is, without a parse. */
  function frame(at: number, camera: number) {
    const data = frames.get(at)?.[camera];
    if (data === undefined || at > tick - delayTicks) return;
    return `"tick":${at},"camera":${camera},"view":${data}`;
  }
  function live(camera: number) {
    const ready = latest.get(camera);
    if (ready) return ready;
    const fields = frame(tick - delayTicks, camera);
    const message = Buffer.from(fields ? `{"type":"live",${fields}}` : '{"type":"waiting"}');
    latest.set(camera, message);
    return message;
  }
  function publish(socket: WebSocket, viewer: Viewer) {
    // Hold live frames back during a highlight, or its size would count as a slow viewer.
    viewer.behind = viewer.clip !== undefined;
    if (viewer.behind) return;
    send(socket, live(viewer.camera));
  }

  sockets.on("connection", (socket, request) => {
    // A denied viewer can keep sending until its close ends. One request a second gets the lowest budget.
    limitMessages(socket, { tickMs: 1000 });
    socket.on("pong", () => pending.delete(socket));
    if (!admitSocket(server, socket, request)) return;
    const deny = () => socket.close(1008, "Spectator access denied");
    if (viewers.size >= limit || tick < 0) return deny();
    let allowed: Set<number>;
    try {
      allowed = new Set(admit(request));
    } catch {
      return deny();
    }
    const camera = allowed.values().next().value;
    if (camera === undefined || [...allowed].some(id => !Number.isSafeInteger(id) || id < 0 || id >= cameras))
      return deny();
    const viewer: Viewer = { allowed, camera, live: true, behind: false };
    viewers.set(socket, viewer);
    socket.once("close", () => viewers.delete(socket));
    publish(socket, viewer);
    let windowStart = performance.now();
    let requests = 0;
    socket.on("message", (data, binary) => {
      if (!viewers.has(socket) || socket.readyState !== WebSocket.OPEN) return;
      const now = performance.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        requests = 0;
      }
      if (binary || ++requests > 30) return deny();
      let command: Record<string, unknown>;
      try {
        command = JSON.parse(data.toString());
      } catch {
        return deny();
      }
      if (!command || typeof command !== "object" || Array.isArray(command)) return deny();
      const keys = Object.keys(command).length;
      if (
        command.type === "live" &&
        keys === 2 &&
        typeof command.camera === "number" &&
        viewer.allowed.has(command.camera)
      ) {
        viewer.camera = command.camera;
        viewer.live = true;
        return publish(socket, viewer);
      }
      const unavailable = () => send(socket, '{"type":"unavailable"}');
      if (
        command.type === "seek" &&
        keys === 2 &&
        typeof command.tick === "number" &&
        Number.isSafeInteger(command.tick)
      ) {
        const item = frame(command.tick, viewer.camera);
        if (!item || viewer.clip) return unavailable();
        viewer.live = false;
        return send(socket, `{"type":"replay",${item}}`);
      }
      if (
        command.type === "highlight" &&
        keys === 3 &&
        typeof command.from === "number" &&
        typeof command.to === "number" &&
        Number.isSafeInteger(command.from) &&
        Number.isSafeInteger(command.to)
      ) {
        const { from, to } = command;
        if (viewer.clip || from > to || !frames.has(from) || to > tick - delayTicks) return unavailable();
        const clip = [];
        // Bound the work per request before joining a whole history into one message.
        let budget = 1024 * 1024;
        for (let at = from; at <= to; at++) {
          const data = frames.get(at)?.[viewer.camera];
          if (data === undefined) return unavailable();
          budget -= Buffer.byteLength(data) + 80;
          if (budget < 0) return unavailable();
          clip.push(`{${frame(at, viewer.camera)}}`);
        }
        // A viewer that never reads owes a pong, so the heartbeat removes it.
        const transfer = { bytes: 0 };
        send(socket, `{"type":"highlight","version":1,"frames":[${clip}]}`, error => {
          // A small clip can end after a later one starts.
          if (viewer.clip !== transfer) return;
          viewer.clip = undefined;
          if (!error && viewer.behind && viewer.live && viewers.has(socket)) publish(socket, viewer);
        });
        transfer.bytes = socket.bufferedAmount;
        if (transfer.bytes) viewer.clip = transfer;
        return;
      }
      deny();
    });
  });

  function capture(initial: State): RoomCapture<State, unknown> {
    if (stopped) return { record() {}, finish() {} };
    const match = ++generation;
    function reset() {
      for (const socket of viewers.keys()) socket.close(1000, "Match changed");
      viewers.clear();
      frames.clear();
      latest.clear();
      tick = -1;
    }
    reset();
    let finished = false;
    function append(state: State) {
      if (finished || generation !== match) return;
      try {
        const views = Array.from({ length: cameras }, (_, camera) => {
          const json = JSON.stringify(project(structuredClone(state), camera));
          if (json === undefined || Buffer.byteLength(json) > 65536) throw new TypeError();
          return json;
        });
        frames.set(++tick, views);
        frames.delete(tick - history);
        latest.clear();
        for (const [socket, viewer] of viewers) if (viewer.live) publish(socket, viewer);
      } catch {
        finished = true;
        reset();
        throw new Error(
          "Spectator capture failed. Check camera projections for JSON compatibility and the 64 KiB limit.",
        );
      }
    }
    append(initial);
    return {
      record: (_inputs, state) => append(state),
      finish() {
        finished = true;
      },
    };
  }

  function close() {
    if (stopped) return;
    stopped = true;
    generation++;
    clearInterval(heartbeat);
    server.off("close", close);
    sockets.close();
    for (const socket of sockets.clients) socket.terminate();
    viewers.clear();
    frames.clear();
    latest.clear();
  }
  server.once("close", close);
  return Object.assign(capture, { close });
}
