import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game } from "./game.ts";

const files: Parameters<typeof createHost>[1] = {
  "/": ["text/html", "examples/burrow/index.html"],
  "/client.js": ["text/javascript", "dist/examples/burrow/client.js"],
  "/game.js": ["text/javascript", "dist/examples/burrow/game.js"],
  "/levels.js": ["text/javascript", "dist/examples/burrow/levels.js"],
  "/src/level.js": ["text/javascript", "dist/src/level.js"],
  "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
};

export function createBurrowHost() {
  return createHost(game, files);
}

runHost(import.meta, createBurrowHost, "Burrow Run", 3179);
