import { once } from "node:events";
import { WebSocket } from "ws";
import type { Admission, RoomSnapshot, Seat } from "../src/room.ts";

/** A real protocol client for integration tests. Do not log frames or session credentials. */
export function peer<View>(url: string, request: Admission, options?: WebSocket.ClientOptions) {
  const socket = new WebSocket(url, options);
  let seat: Seat | undefined;
  let latest: RoomSnapshot<View> | undefined;
  let sequence = 0;
  const changes = new EventTarget();
  const closed = new Promise<number>(resolve => {
    socket.once("close", code => {
      resolve(code);
      changes.dispatchEvent(new Event("change"));
    });
  });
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
  return {
    socket,
    closed,
    until,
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
