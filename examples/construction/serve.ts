import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game } from "./game.ts";

export function createConstructionHost() {
  return createHost(game, {
    "/": ["text/html", "examples/construction/index.html"],
    "/client.js": ["text/javascript", "dist/examples/construction/client.js"],
    "/game.js": ["text/javascript", "dist/examples/construction/game.js"],
    "/src/construction.js": ["text/javascript", "dist/src/construction.js"],
    "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  });
}
runHost(import.meta, createConstructionHost, "Beam Yard", 3199);
