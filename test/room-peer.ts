import { once } from "node:events";
import { WebSocket } from "ws";
import type { Admission, RoomSnapshot, Seat } from "../src/room.ts";

const open = new Map<WebSocket, Promise<number>>();

/** End every client and wait. A late close would clear one of the next test's mocked timers. */
export async function closePeers() {
  for (const socket of open.keys()) socket.terminate();
  await Promise.all(open.values());
}

/** A real protocol client for integration tests. Do not log frames or session credentials. */
export function peer<View>(url: string, request: Admission, options?: WebSocket.ClientOptions) {
  const socket = new WebSocket(url, options);
  let seat: Seat | undefined;
  let latest: RoomSnapshot<View> | undefined;
  let sequence = 0;
  const changes = new EventTarget();
  const closed = new Promise<number>(resolve => {
    socket.once("close", code => {
      open.delete(socket);
      resolve(code);
      changes.dispatchEvent(new Event("change"));
    });
  });
  open.set(socket, closed);
  socket.on("error", () => socket.terminate());
  socket.once("open", () => socket.send(JSON.stringify(request)));
  socket.on("message", bytes => {
    const frame: Seat | RoomSnapshot<View> | { type: "invite" } = JSON.parse(bytes.toString());
    if (frame.type === "seat") {
      seat = frame;
      socket.send(JSON.stringify({ type: "ready" }));
    } else if (frame.type !== "invite") latest = frame;
    changes.dispatchEvent(new Event("change"));
  });

  async function until(check: (frame: RoomSnapshot<View>) => boolean, timeout = 4000) {
    const signal = AbortSignal.timeout(timeout);
    while (!latest || !check(latest)) {
      if (socket.readyState === WebSocket.CLOSED) throw new Error("Room closed before expected state.");
      await once(changes, "change", { signal });
    }
    return latest;
  }
  /** The host has processed all earlier messages from this client when it answers. */
  async function flush() {
    socket.ping();
    await once(socket, "pong");
  }
  return {
    socket,
    closed,
    until,
    flush,
    get seat() {
      if (!seat) throw new Error("Wait for admission first.");
      return seat;
    },
    get frame() {
      if (!latest) throw new Error("Wait for the first snapshot.");
      return latest;
    },
    send(input: unknown, epoch = latest?.epoch, serial = ++sequence) {
      socket.send(JSON.stringify({ type: "input", input, epoch, sequence: serial }));
    },
  };
}
