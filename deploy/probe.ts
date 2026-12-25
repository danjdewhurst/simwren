import { on } from "node:events";
import { get } from "node:http";
import { WebSocket } from "ws";
import type { Admission } from "../src/room.ts";
import type { createRoomHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";
import { discardsSaves } from "../src/server/rooms.ts";
import { createProfileKey } from "../src/server/saves.ts";
import type { Settings } from "./config.ts";

function request(port: number, path: string, host: string, signal: AbortSignal) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = get({ host: "127.0.0.1", port, path, headers: { Host: host }, signal }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on("error", reject);
  });
}

/** The host has saves, but it cannot read its store. */
export class SaveStoreError extends Error {
  override name = "SaveStoreError";
  constructor() {
    super("The player save store cannot open.");
  }
}

/** Use a disposable listener so failed admission cannot expose a broken release. */
export async function probe(host: ReturnType<typeof createRoomHost>, config: Settings) {
  discardsSaves.add(host.server);
  const { port, close } = await listenHost(host, 0, "127.0.0.1");
  const signal = AbortSignal.timeout(10_000);
  const origin = config.origin ?? "http://127.0.0.1:" + port;
  const authority = new URL(origin).host;
  const clients = new Set<WebSocket>();
  try {
    const denied = authority === "blocked.invalid" ? "other.invalid" : "blocked.invalid";
    if ((await request(port, "/", denied, signal)) !== 403) throw new Error("Missing host policy.");
    for (const path of ["/", "/client.js", "/healthz"]) {
      if ((await request(port, path, authority, signal)) !== 200) throw new Error("Missing game asset.");
    }

    const slots = host.rooms.capacity / config.maxRooms;
    if (!Number.isInteger(slots) || slots < 1 || slots > 64) throw new Error("Invalid room capacity.");
    const taken = new Set<number>();
    let roomId: string | undefined;
    async function join(admission: Admission): Promise<void> {
      const socket = new WebSocket("ws://127.0.0.1:" + port + "/play", {
        headers: { Host: authority },
        origin,
      });
      clients.add(socket);
      socket.on("error", () => socket.terminate());
      socket.once("open", () => socket.send(JSON.stringify(admission)));
      let closed: number | undefined;
      socket.once("close", code => {
        closed = code;
      });
      let slot: number | undefined;
      let invite: string | undefined;
      for await (const [raw] of on(socket, "message", { signal, close: ["close"] })) {
        const frame = JSON.parse(raw.toString());
        if (slot === undefined) {
          if (frame?.type !== "seat" || !Number.isSafeInteger(frame.slot)) break;
          if (frame.slot < 0 || frame.slot >= slots || taken.has(frame.slot)) break;
          taken.add(frame.slot);
          if (admission.type === "create") {
            roomId = frame.roomId;
            if (slots > 1) {
              if (typeof frame.invite !== "string" || !frame.invite) break;
              invite = frame.invite;
            }
          }
          if (!roomId || frame.roomId !== roomId) break;
          slot = frame.slot;
          socket.send(JSON.stringify({ type: "ready" }));
          continue;
        }
        // Hosts with partial snapshots send the entities in place of a full state.
        const viewed =
          frame?.type === "partial"
            ? frame.version === 1 && Array.isArray(frame.changed)
            : frame?.type === "snapshot" && "state" in frame;
        if (
          !viewed ||
          frame.roomId !== roomId ||
          frame.slot !== slot ||
          !Array.isArray(frame.connected) ||
          frame.connected.length !== slots ||
          frame.connected[frame.slot] !== true
        )
          break;
        if (invite) {
          const guest = { type: "join", invite } as const;
          const guests = Array.from({ length: slots - 1 }, () => join(guest));
          invite = undefined;
          await Promise.all(guests);
        }
        if (frame.phase === "playing" && frame.connected.every(Boolean)) return;
      }
      if (closed === 4013) throw new SaveStoreError();
      throw new Error("A player could not start a private match.");
    }
    // A returning player sends a profile key, so a host with saves must read its store. Other hosts ignore the key.
    await join({ type: "create", profile: createProfileKey() });
  } finally {
    for (const socket of clients) socket.terminate();
    await close();
  }
}
