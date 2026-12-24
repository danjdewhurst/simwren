import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game } from "./game.ts";

export function createBurrowboundHost() {
  return createHost(game, {
    "/": ["text/html", "examples/burrowbound/index.html"],
    "/client.js": ["text/javascript", "dist/examples/burrowbound/client.js"],
    "/game.js": ["text/javascript", "dist/examples/burrowbound/game.js"],
    "/art.js": ["text/javascript", "dist/examples/burrowbound/art.js"],
    "/src/client/audio.js": ["text/javascript", "dist/src/client/audio.js"],
    "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  });
}
runHost(import.meta, createBurrowboundHost, "Burrowbound", 3180);
