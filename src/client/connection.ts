import type { Snapshot } from "../game.ts";

/** Receive this slot's snapshots and send commands to the room on the current origin. */
export function connect<View, Input>(
  draw: (snapshot: Snapshot<View>) => void,
  closed: (reason: "full" | "disconnected") => void,
) {
  const socket = new WebSocket(new URL("/play", location.href));
  socket.onmessage = event => draw(JSON.parse(event.data));
  socket.onclose = event => closed(event.code === 4001 ? "full" : "disconnected");
  return {
    send(command: Input) {
      if (socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(command));
      return true;
    },
    close: () => socket.close(),
  };
}
