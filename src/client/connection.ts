import type { Snapshot } from "../game.ts";

/** Receive this slot's snapshots and send commands to the room on the current origin. */
export function connect<View, Input>(
  draw: (snapshot: Snapshot<View>) => void,
  closed: (reason: "full" | "disconnected") => void,
) {
  const socket = new WebSocket(new URL("/play", location.href));
  let first = true;
  socket.onmessage = async event => {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      const frame: unknown = JSON.parse(event.data);
      if (!isSnapshot(frame)) throw new Error("Invalid snapshot");
      // The paired host owns the game-specific view type.
      const notify = first;
      first = false;
      await draw(frame as Snapshot<View>);
      if (notify && socket.readyState === WebSocket.OPEN)
        globalThis.dispatchEvent?.(new Event("simwren:draw"));
    } catch {
      console.error("Could not render the room snapshot. Check the host and client versions.");
      socket.close(4002, "Invalid snapshot");
    }
  };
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

function isSnapshot(frame: unknown): frame is Snapshot<unknown> {
  if (
    !frame ||
    typeof frame !== "object" ||
    !("slot" in frame) ||
    !("connected" in frame) ||
    !("state" in frame)
  )
    return false;
  const { slot, connected } = frame;
  return (
    typeof slot === "number" &&
    Number.isInteger(slot) &&
    slot >= 0 &&
    Array.isArray(connected) &&
    connected.every(value => typeof value === "boolean") &&
    connected[slot] === true
  );
}
