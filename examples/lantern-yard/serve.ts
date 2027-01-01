import { requireLocalHost } from "../../src/server.ts";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { runHost } from "../host.ts";
import { pageFiles } from "../trail-files.ts";
import { game, type State, type Move, type View } from "./game.ts";

const files = pageFiles(
  "lantern-yard",
  ["client", "timing", "aim", "scene"],
  ["trig", "client/connection", "client/ui"],
);
files["/player-names.js"] = ["text/javascript", "dist/examples/player-names.js"];
files["/press-counter.js"] = ["text/javascript", "dist/examples/press-counter.js"];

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
