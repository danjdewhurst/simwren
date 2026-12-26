import { fileURLToPath } from "node:url";
import { requireLocalHost } from "../../src/server.ts";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { runHost } from "../host.ts";
import { game, type State, type Move, type View } from "./game.ts";

const three = import.meta.resolve("three");
const files: Parameters<typeof createHost>[1] = {
  "/": ["text/html", "examples/lantern-yard/index.html"],
  "/client.js": ["text/javascript", "dist/examples/lantern-yard/client.js"],
  "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
  "/player-names.js": ["text/javascript", "dist/examples/player-names.js"],
  "/press-counter.js": ["text/javascript", "dist/examples/press-counter.js"],
  "/timing.js": ["text/javascript", "dist/examples/lantern-yard/timing.js"],
  "/aim.js": ["text/javascript", "dist/examples/lantern-yard/aim.js"],
  "/scene.js": ["text/javascript", "dist/examples/lantern-yard/scene.js"],
  "/src/trig.js": ["text/javascript", "dist/src/trig.js"],
  "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  "/three.module.js": ["text/javascript", fileURLToPath(three)],
  "/three.core.js": ["text/javascript", fileURLToPath(new URL("./three.core.js", three))],
  "/three-license": ["text/plain", fileURLToPath(new URL("../LICENSE", three))],
};

export function createYardHost(capture?: Parameters<typeof createHost<State, Move, View>>[2]) {
  const host = createHost(
    // A congested client must disconnect before it can miss a roster reset.
    { ...game, cadence: { every: 1, maxCatchUp: 1 } },
    files,
    capture,
  );
  requireLocalHost(host.server);
  return host;
}

export function createYardRooms(options: RoomOptions<State, Move> = {}) {
  const host = createRoomHost(game, { ...files, ...roomClientFiles("/src/client/connection.js") }, options);
  requireLocalHost(host.server);
  return host;
}

runHost(import.meta, createYardHost, "Lantern Yard", 3181);
