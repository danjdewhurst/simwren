import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { acceptsCommand, type Game, type PrivateGame, playerView, type Snapshot } from "./game.ts";

// Internal to the SDK. Only dev hosts opt in, so deployed hosts keep their own proxy policy.
// Resolve the same key even if a local SDK link loads two module instances.
const localOnly = Symbol.for("simwren.dev.localOnly");

export function requireLocalHost(server: Server) {
  Object.defineProperty(server, localOnly, { value: true });
}

export function acceptsHost(server: Server, host: string | undefined) {
  if (!(localOnly in server)) return true;
  const address = server.address();
  if (!address || typeof address === "string") return false;
  const name = host?.toLowerCase();
  if (address.port === 80 && (name === "127.0.0.1" || name === "localhost")) return true;
  return name === "127.0.0.1:" + address.port || name === "localhost:" + address.port;
}

interface RoomCapture<State, Input> {
  record(inputs: readonly (Input | null)[], state: State): void;
  finish(): void;
}

/**
 * One room per server. Each nonempty roster starts a fresh capture until the next join or leave.
 * Hooks run synchronously and must leave the game's inputs and states unchanged.
 * A failed record discards the capture without calling finish.
 */
export function attachRoom<State, Input, View = State>(
  server: Server,
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  startCapture?: (initialState: State) => RoomCapture<State, Input>,
) {
  const sockets = new WebSocketServer({ server, path: "/play", maxPayload: 1024 });
  const players = Array<WebSocket | null>(game.slots).fill(null);
  const pending = Array<Input | null>(game.slots).fill(null);
  let state = game.initial();
  let capture: RoomCapture<State, Input> | undefined;

  const isOpen = (player: WebSocket | null) => player?.readyState === WebSocket.OPEN;
  function waiting() {
    return game.requireFullRoom && !players.every(isOpen);
  }

  function publish() {
    const connected = game.requireFullRoom ? players.map(isOpen) : players.map(Boolean);
    players.forEach((player, slot) => {
      if (player?.readyState !== WebSocket.OPEN || player.bufferedAmount > 65536) return;
      const snapshot: Snapshot<State | View> = { slot, connected, state: playerView(game, state, slot) };
      player.send(JSON.stringify(snapshot));
    });
  }

  function reset() {
    pending.fill(null);
    state = game.initial();
    try {
      capture?.finish();
    } catch {
      console.error("Could not save room capture. Check directory permissions, file limits and free space.");
    }
    capture = undefined;
    if (startCapture && players.some(Boolean)) {
      try {
        capture = startCapture(state);
      } catch {
        console.error("Could not start room capture. Check the initial state and capture settings.");
      }
    }
    publish();
  }

  sockets.on("connection", (socket, request) => {
    socket.on("error", () => socket.terminate());
    if (!acceptsHost(server, request.headers.host)) return socket.close(1008, "Host mismatch");
    const origin = request.headers.origin;
    if (
      origin &&
      origin !== "http://" + request.headers.host &&
      origin !== "https://" + request.headers.host
    ) {
      return socket.close(1008, "Origin mismatch");
    }
    const slot = players.indexOf(null);
    if (slot === -1) return socket.close(4001, "Room full");
    players[slot] = socket;
    reset();

    socket.on("message", (data, binary) => {
      if (binary || waiting()) return;
      if (game.inputPolicy === "first" && pending[slot] !== null) return;
      let input: unknown;
      try {
        input = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (input === null) return;
      if (game.normalizeInput) {
        if (!game.accepts(input)) return;
        input = game.normalizeInput(input);
      }
      if (acceptsCommand(game, state, slot, input)) pending[slot] = input;
    });
    socket.on("close", () => {
      players[slot] = null;
      reset();
    });
  });

  const timer = setInterval(() => {
    if (!players.some(Boolean)) return;
    if (waiting()) return publish();
    const inputs = pending.slice();
    state = game.step(state, inputs);
    pending.fill(null);
    try {
      capture?.record(inputs, state);
    } catch {
      capture = undefined;
      console.error("Discarded room capture. Check session limits and JSON compatibility.");
    }
    publish();
  }, game.tickMs);

  server.once("close", () => clearInterval(timer));
  return sockets;
}
