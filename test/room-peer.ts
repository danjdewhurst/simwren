import { once } from "node:events";
import type { TestContext } from "node:test";
import { Worker } from "node:worker_threads";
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

  /** Check each frame as it arrives. Two frames can come in one read, so a later look would miss the first. */
  async function until(check: (frame: RoomSnapshot<View>) => boolean, timeout = 4000) {
    const ended = new AbortController();
    const signal = AbortSignal.timeout(timeout);
    try {
      return await new Promise<RoomSnapshot<View>>((resolve, reject) => {
        const look = () => {
          try {
            if (latest && check(latest)) resolve(latest);
            else if (socket.readyState === WebSocket.CLOSED)
              reject(new Error("Room closed before expected state."));
          } catch (error) {
            reject(error);
          }
        };
        changes.addEventListener("change", look, { signal: ended.signal });
        signal.addEventListener("abort", () => reject(signal.reason), { signal: ended.signal });
        look();
      });
    } finally {
      ended.abort();
    }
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

/** A client on its own thread. It confirms its seat and answers a ping even while the host stalls. */
export function threadPeer(t: TestContext, url: string, request?: Admission) {
  const answers = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(
    `const { WebSocket } = require("ws");
    const { parentPort, workerData } = require("node:worker_threads");
    const { url, request, answers } = workerData;
    const socket = new WebSocket(url);
    // The socket has written its pong before this event.
    socket.on("ping", () => {
      Atomics.add(answers, 0, 1);
      Atomics.notify(answers, 0);
    });
    if (request) socket.on("open", () => socket.send(JSON.stringify(request)));
    socket.once("message", data => {
      if (request) socket.send('{"type":"ready"}');
      parentPort.postMessage(JSON.parse(data));
    });`,
    { eval: true, workerData: { url, request, answers } },
  );
  t.after(() => worker.terminate());
  return {
    first: once(worker, "message", { signal: t.signal }).then(([frame]) => frame),
    /** Block this thread until the client has answered its first ping. */
    stall: () => Atomics.wait(answers, 0, 0, 5000),
  };
}
