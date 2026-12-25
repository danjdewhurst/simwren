import type { Game } from "../../src/game.ts";
import { assetFiles } from "../../src/server/assets.ts";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { runHost } from "../host.ts";
import { type Burrow, game, type Move } from "./game.ts";

const files: Parameters<typeof createHost>[1] = {
  "/": ["text/html", "examples/burrow/index.html"],
  "/client.js": ["text/javascript", "dist/examples/burrow/client.js"],
  "/game.js": ["text/javascript", "dist/examples/burrow/game.js"],
  "/levels.js": ["text/javascript", "dist/examples/burrow/levels.js"],
  "/render.js": ["text/javascript", "dist/examples/burrow/render.js"],
  "/player-names.js": ["text/javascript", "dist/examples/player-names.js"],
  "/walk.js": ["text/javascript", "dist/examples/walk.js"],
  "/glide.js": ["text/javascript", "dist/examples/glide.js"],
  "/src/level.js": ["text/javascript", "dist/src/level.js"],
  "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
  "/src/client/assets.js": ["text/javascript", "dist/src/client/assets.js"],
};
// The sprite sheet that examples/burrow/assets.json declares, at /assets/sprites.
const sprites = () => assetFiles("examples/burrow");

/** Host Burrow Run. Tests can pass rules with another start state. */
export function createBurrowHost(rules: Game<Burrow, Move> = game) {
  return createHost(rules, { ...files, ...sprites() });
}

export function createBurrowRooms(options: RoomOptions<Burrow, Move> = {}) {
  return createRoomHost(
    game,
    { ...files, ...sprites(), ...roomClientFiles("/src/client/connection.js") },
    options,
  );
}

runHost(import.meta, () => createBurrowHost(), "Burrow Run", 3179);
