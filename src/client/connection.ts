import type { Snapshot } from "../game.ts";
import type { Practice, PracticeBots } from "../room.ts";

/**
 * Receive this slot's snapshots and send commands to the room on the current origin. Each snapshot calls `draw`, also
 * while the promise of an earlier draw is pending. After a wait, paint only if no newer snapshot arrived.
 */
export function connect<View, Input>(
  draw: (snapshot: Snapshot<View>) => void,
  closed: (reason: "full" | "disconnected") => void,
  traffic?: (direction: "rx" | "tx", bytes: number) => void,
  chat?: (packet: ArrayBuffer) => void,
) {
  // Older browsers with import maps accept only ws: and wss: here.
  const url = new URL("/play", location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  if (chat) socket.binaryType = "arraybuffer";
  const encoder = traffic ? new TextEncoder() : undefined;
  function observe(direction: "rx" | "tx", payload: string) {
    try {
      if (encoder) traffic?.(direction, encoder.encode(payload).length);
    } catch {
      // An optional observer cannot change transport behaviour.
    }
  }
  let revision: number | undefined;
  let first = true;
  let sequence = 0;
  let vacant = false;
  const seats = new Set<{ close(): void }>();
  function stopBots() {
    for (const bot of seats) bot.close();
    seats.clear();
  }
  let ended = false;
  function finish(reason: "full" | "disconnected") {
    if (ended) return;
    ended = true;
    clearTimeout(silence);
    stopBots();
    closed(reason);
  }
  /**
   * The network can fail without a close event. A host that sends `ack` repeats the last snapshot of a quiet room at
   * least every 30 seconds. Another host can stay silent for longer, so set no limit there. A page that slept can run
   * a late timer before it reads its messages, so wait once more.
   */
  let silence: ReturnType<typeof setTimeout> | undefined;
  function listen({ ack }: Snapshot<unknown>) {
    clearTimeout(silence);
    if (ack === undefined) return;
    silence = setTimeout(() => {
      silence = setTimeout(() => {
        // The other side cannot answer the close, so do not wait for it.
        socket.close();
        finish("disconnected");
      }, 10_000);
    }, 35_000);
  }
  socket.onmessage = async event => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (chat && event.data instanceof ArrayBuffer) return chat(event.data);
    try {
      observe("rx", event.data);
      const frame: unknown = JSON.parse(event.data);
      if (!isSnapshot(frame)) throw new Error("Invalid snapshot");
      listen(frame);
      // The paired host owns the game-specific view type.
      revision = frame.chatRevision;
      vacant = !frame.connected.every(Boolean);
      const notify = first;
      first = false;
      try {
        await draw(frame as Snapshot<View>);
      } catch (error) {
        // Close first, because an error handler can throw or close the connection itself.
        socket.close(4002, "Invalid snapshot");
        if (typeof reportError === "function") reportError(error);
        else console.error(error);
        return;
      }
      if (notify && socket.readyState === WebSocket.OPEN)
        globalThis.dispatchEvent?.(new Event("simwren:draw"));
    } catch {
      // Never log a malformed frame, which can hold private state.
      console.error("Could not render the room snapshot. Check the host and client versions.");
      socket.close(4002, "Invalid snapshot");
    }
  };
  socket.onclose = event => finish(event.code === 4001 ? "full" : "disconnected");
  return {
    /** Return the command's sequence on this connection, from 1, or false if the socket is closed. */
    send(command: Input): number | false {
      if (socket.readyState !== WebSocket.OPEN) return false;
      const payload = JSON.stringify(command);
      socket.send(payload);
      const id = ++sequence;
      observe("tx", payload);
      return id;
    },
    sendChat(packet: object, roster: number | undefined) {
      if (revision === undefined || revision !== roster || !chat || socket.readyState !== WebSocket.OPEN)
        return;
      if ("action" in packet && packet.action === "voice" && socket.bufferedAmount >= 16384) return;
      const bytes = new TextEncoder().encode(JSON.stringify({ ...packet, revision }));
      if (bytes.length <= 1024) socket.send(bytes);
    },
    /**
     * Handle the `critical` events of a private host with `partial: true`, once for each tick and before
     * its draw. Call this directly after `connect()`. A single-room host leaves `critical` in the view and
     * never calls the handler.
     */
    onCritical(_handler: (tick: number, events: readonly unknown[]) => void) {},
    /**
     * Let bots play from this page. Each one takes a real seat through its own connection, so call `start()`
     * only when the player asks for it. A bot answers at most once for each tick with a command, or null.
     */
    practice(bots: PracticeBots<View, Input>): Practice {
      return {
        start() {
          if (!vacant || socket.readyState !== WebSocket.OPEN) return false;
          let last: number | undefined;
          const bot = connect<View, Input>(
            ({ slot, state, tick }) => {
              if (!seats.has(bot) || (tick !== undefined && tick === last)) return;
              last = tick;
              // Like the playtest and dev, give the tick of the step that takes this command.
              const input = bots[slot]?.(state, (tick ?? 0) + 1) ?? null;
              if (input !== null) bot.send(input);
            },
            () => seats.delete(bot),
          );
          seats.add(bot);
          return true;
        },
        stop: stopBots,
        get active() {
          return seats.size;
        },
      };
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
  const counter = (value: unknown) =>
    value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return (
    counter("chatRevision" in frame ? frame.chatRevision : undefined) &&
    counter("tick" in frame ? frame.tick : undefined) &&
    counter("ack" in frame ? frame.ack : undefined) &&
    typeof slot === "number" &&
    Number.isInteger(slot) &&
    slot >= 0 &&
    Array.isArray(connected) &&
    connected.every(value => typeof value === "boolean") &&
    connected[slot] === true
  );
}
