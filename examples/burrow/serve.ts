import { assetFiles } from "../../src/server/assets.ts";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game } from "./game.ts";

const files: Parameters<typeof createHost>[1] = {
  "/": ["text/html", "examples/burrow/index.html"],
  "/client.js": ["text/javascript", "dist/examples/burrow/client.js"],
  "/game.js": ["text/javascript", "dist/examples/burrow/game.js"],
  "/levels.js": ["text/javascript", "dist/examples/burrow/levels.js"],
  "/render.js": ["text/javascript", "dist/examples/burrow/render.js"],
  "/src/level.js": ["text/javascript", "dist/src/level.js"],
  "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
  "/src/client/assets.js": ["text/javascript", "dist/src/client/assets.js"],
};

export function createBurrowHost() {
  // The sprite sheet that examples/burrow/assets.json declares, at /assets/sprites.
  return createHost(game, { ...files, ...assetFiles("examples/burrow") });
}

runHost(import.meta, createBurrowHost, "Burrow Run", 3179);
