import { fileURLToPath } from "node:url";
import { requireLocalHost } from "../../src/server.ts";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { runHost } from "../host.ts";
import { initial, game, type State, type Move, type Packet } from "./game.ts";

const three = import.meta.resolve("three");
const files: Parameters<typeof createHost>[1] = {
  "/": ["text/html", "examples/castle-crash/index.html"],
  "/client.js": ["text/javascript", "dist/examples/castle-crash/client.js"],
  "/shared.js": ["text/javascript", "dist/examples/castle-crash/shared.js"],
  "/player-names.js": ["text/javascript", "dist/examples/player-names.js"],
  "/scene.js": ["text/javascript", "dist/examples/castle-crash/scene.js"],
  "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  "/three.module.js": ["text/javascript", fileURLToPath(three)],
  "/three.core.js": ["text/javascript", fileURLToPath(new URL("./three.core.js", three))],
  "/three-license": ["text/plain", fileURLToPath(new URL("../LICENSE", three))],
};

export function createCastleHost(capture?: Parameters<typeof createHost<State, Move, Packet>>[2]) {
  let match = 0;
  const host = createHost<State, Move, Packet>({ ...game, initial: () => initial(++match) }, files, capture);
  requireLocalHost(host.server);
  return host;
}

export function createCastleRooms(options: RoomOptions<State, Move> = {}) {
  // The client starts a fresh view when the match number changes, so each room needs its own number.
  let match = 0;
  const host = createRoomHost<State, Move, Packet>(
    { ...game, initial: () => initial(++match) },
    { ...files, ...roomClientFiles("/src/client/connection.js") },
    options,
  );
  requireLocalHost(host.server);
  return host;
}

runHost(import.meta, createCastleHost, "Castle Crash", 3830);
