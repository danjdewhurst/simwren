import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { Game, Snapshot } from "./game.ts";

// One room per server. A new roster always starts a fresh round.
export function attachRoom<State, Input>(server: Server, game: Game<State, Input>) {
  const sockets = new WebSocketServer({ server, path: "/play", maxPayload: 1024 });
  const players = Array<WebSocket | null>(game.slots).fill(null);
  const pending = Array<Input | null>(game.slots).fill(null);
  let state = game.initial();

  function publish() {
    const connected = players.map(Boolean);
    players.forEach((player, slot) => {
      if (player?.readyState !== WebSocket.OPEN || player.bufferedAmount > 65536) return;
      const snapshot: Snapshot<State> = { slot, connected, state };
      player.send(JSON.stringify(snapshot));
    });
  }

  function reset() {
    pending.fill(null);
    state = game.initial();
    publish();
  }

  sockets.on("connection", (socket, request) => {
    socket.on("error", () => socket.terminate());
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
      if (binary) return;
      let input: unknown;
      try {
        input = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (game.accepts(input)) pending[slot] = input;
    });
    socket.on("close", () => {
      players[slot] = null;
      reset();
    });
  });

  const timer = setInterval(() => {
    if (!players.some(Boolean)) return;
    state = game.step(state, pending.slice());
    pending.fill(null);
    publish();
  }, game.tickMs);

  server.once("close", () => clearInterval(timer));
  return sockets;
}
