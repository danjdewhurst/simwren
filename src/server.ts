import { createChat, type ChatPolicy } from "./server/chat.ts";
import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { Game, PrivateGame } from "./game.ts";
import { roomTimer, createMatch, type RoomCapture } from "./server/match.ts";

// Internal to the SDK. Only dev hosts opt in, so deployed hosts keep their own proxy policy.
// Resolve the same key even if a local SDK link loads two module instances.
const localOnly = Symbol.for("simwren.dev.localOnly");
const persistent = new WeakSet<Server>();
/** @internal Keep a local match across seat changes. Private games must reset the changed seat. Empty rooms pause. */
export function retainMatch(server: Server) {
  persistent.add(server);
}
const stepObserver = Symbol.for("simwren.dev.stepObserver");

/** A dev host can route requests to a server that does not listen. `listener` owns the port. */
export function requireLocalHost(server: Server, listener: Server = server) {
  Object.defineProperty(server, localOnly, { value: listener });
}

/** @internal Only the dev host times steps. Deployed hosts never set an observer. */
export interface StepObserver {
  /** One room step: the rules step and the snapshot publish, in milliseconds. */
  step(stepMs: number, publishMs: number, tick: number): void;
  /** The tick timer fired, but the room waits for players. */
  idle(): void;
}

/** @internal */
export function observeSteps(server: Server, observer: StepObserver) {
  Object.defineProperty(server, stepObserver, { value: observer });
}

export function acceptsHost(server: Server, host: string | undefined) {
  if (!(localOnly in server)) return true;
  // Older SDK copies store true. Newer ones store the listening server.
  const listener = (server as Server & { [localOnly]: unknown })[localOnly];
  const address = (typeof listener === "object" && listener ? (listener as Server) : server).address();
  if (!address || typeof address === "string") return false;
  const name = host?.toLowerCase();
  if (address.port === 80 && (name === "127.0.0.1" || name === "localhost")) return true;
  return name === "127.0.0.1:" + address.port || name === "localhost:" + address.port;
}

/** Apply the same host and origin policy before either transport accepts commands. */
export function admitSocket(server: Server, socket: WebSocket, request: IncomingMessage) {
  socket.on("error", () => socket.terminate());
  const { host, origin } = request.headers;
  if (!acceptsHost(server, host)) {
    socket.close(1008, "Host mismatch");
    return false;
  }
  if (origin && origin !== "http://" + host && origin !== "https://" + host) {
    socket.close(1008, "Origin mismatch");
    return false;
  }
  return true;
}

/**
 * One room per server. Each nonempty roster starts a fresh capture until the next join or leave.
 * Hooks run synchronously and must leave the game's inputs and states unchanged.
 * A runtime game failure stops this room until the host is replaced.
 * A failed record discards the capture without calling finish.
 */
export function attachRoom<State, Input, View = State>(
  server: Server,
  game: (Game<State, Input> | PrivateGame<State, Input, View>) & {
    resetSeat?: (state: State, slot: number) => State;
  },
  startCapture?: (initialState: State) => RoomCapture<State, Input>,
  policy?: ChatPolicy<State>,
) {
  const cadence = roomTimer(game);
  const sockets = new WebSocketServer({ server, path: "/play", maxPayload: 1024 });
  const players = Array<WebSocket | null>(game.slots).fill(null);
  let chatRevision = 0;
  const chat = policy && createChat(policy, players);
  // Each connection numbers its commands from 1. The room handles them in order.
  const handled = Array<number>(game.slots).fill(0);
  const applied = handled.slice();
  let match = createMatch(game);

  const isOpen = (player: WebSocket | null) => player?.readyState === WebSocket.OPEN;
  function waiting() {
    return game.requireFullRoom && !players.every(isOpen);
  }

  function publish(advanced = false) {
    if (advanced && persistent.has(server))
      handled.forEach((ack, i) => {
        applied[i] = ack;
      });
    if (advanced && !cadence.due(match.tick, match.state)) return;
    const connected = game.requireFullRoom ? players.map(isOpen) : players.map(Boolean);
    players.forEach((player, slot) => {
      if (player?.readyState !== WebSocket.OPEN) return;
      if (player.bufferedAmount > 65536) {
        if (game.cadence) player.terminate();
        return;
      }
      const frame = {
        ...match.snapshot(slot, connected),
        ...(chat && { chatRevision }),
        tick: match.tick,
        ack: persistent.has(server) ? applied[slot] : handled[slot],
      };
      player.send(JSON.stringify(frame));
    });
  }

  let idleTicks = 0;
  function reset(slot: number) {
    idleTicks = 0;
    chat?.reset(slot, ++chatRevision);
    if (persistent.has(server)) {
      match.clear(slot, game.resetSeat);
      applied[slot] = 0;
      publish();
      return;
    }
    match.finish();
    // Pass only the initial state. A single room never restores saved progress.
    match = createMatch(
      game,
      startCapture && players.some(Boolean) ? initial => startCapture(initial) : undefined,
    );
    publish();
  }

  let failed = false;
  function run(operation: string, action: () => void) {
    if (failed) return;
    try {
      action();
    } catch {
      // A callback may have partially changed the state. Never reuse this match.
      failed = true;
      stopTimer();
      match.clear();
      match.finish();
      for (const player of players) player?.close(1011, "Game failed");
      players.fill(null);
      console.error(
        `Room failed during ${operation} at tick ${match.tick}. Check game callbacks and restart the affected host.`,
      );
    }
  }

  sockets.on("connection", (socket, request) => {
    if (!admitSocket(server, socket, request)) return;
    if (failed) return socket.close(1011, "Game failed");
    const slot = players.indexOf(null);
    if (slot === -1) return socket.close(4001, "Room full");
    players[slot] = socket;
    handled[slot] = 0;
    run("roster reset", () => reset(slot));
    if (failed) return;

    socket.on("message", (data, binary) =>
      run("message", () => {
        if (binary && chat) {
          if (players[slot] === socket && isOpen(socket))
            chat.receive(match.state, slot, data.toString(), chatRevision);
          return;
        }
        if (players[slot] === socket) handled[slot] = (handled[slot] ?? 0) + 1;
        if (binary || waiting()) return;
        let input: unknown;
        try {
          input = JSON.parse(data.toString());
        } catch {
          return;
        }
        match.queue(slot, input);
      }),
    );
    socket.on("close", () => {
      players[slot] = null;
      run("roster reset", () => reset(slot));
    });
  });

  function tick() {
    const observer = (server as Server & { [stepObserver]?: StepObserver })[stepObserver];
    if (!players.some(Boolean)) return observer?.idle();
    if (waiting()) {
      observer?.idle();
      if (game.cadence && ++idleTicks % game.cadence.every !== 0) return;
      return publish();
    }
    if (!observer) {
      match.advance();
      return publish(true);
    }
    const started = performance.now();
    match.advance();
    const stepped = performance.now();
    publish(true);
    observer.step(stepped - started, performance.now() - stepped, match.tick);
  }

  const stopTimer = cadence.start(() => run("tick", tick));

  server.once("close", () => stopTimer());
  return sockets;
}
