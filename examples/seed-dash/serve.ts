import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import type { Field, Point } from "./game.ts";
import { runHost } from "../host.ts";
import { createCapture } from "./capture.ts";
import { game } from "./game.ts";

const capture = () => (process.env.SIMWREN_CAPTURE === "1" ? createCapture() : undefined);

const files: Parameters<typeof createHost>[1] = {
  "/": ["text/html", "examples/seed-dash/index.html"],
  "/client.js": ["text/javascript", "dist/examples/seed-dash/client.js"],
  "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
  "/game.js": ["text/javascript", "dist/examples/seed-dash/game.js"],
};

export function createSeedDashHost() {
  return createHost(game, files, capture());
}

export function createSeedDashRooms(options: RoomOptions<Field, Point> = {}, extra: typeof files = {}) {
  return createRoomHost(
    game,
    { ...files, ...extra, ...roomClientFiles("/src/client/connection.js") },
    {
      capture: capture(),
      verifyScore: (before, after, slot) =>
        (after.birds[slot]?.score ?? 0) > (before.birds[slot]?.score ?? 0),
      ...options,
    },
  );
}

runHost(import.meta, createSeedDashHost, "Seed Dash", 3177);
