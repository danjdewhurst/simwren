import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game } from "./game.ts";

/** Host Thornwall. Tests can pass rules with another start state. */
export function createThornwallHost(rules = game) {
  return createHost(rules, {
    "/": ["text/html", "examples/thornwall/index.html"],
    "/client.js": ["text/javascript", "dist/examples/thornwall/client.js"],
    "/game.js": ["text/javascript", "dist/examples/thornwall/game.js"],
    "/art.js": ["text/javascript", "dist/examples/thornwall/art.js"],
    "/src/level.js": ["text/javascript", "dist/src/level.js"],
    "/src/input.js": ["text/javascript", "dist/src/input.js"],
    "/src/random.js": ["text/javascript", "dist/src/random.js"],
    "/src/predict.js": ["text/javascript", "dist/src/predict.js"],
    "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
    "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
  });
}
runHost(import.meta, () => createThornwallHost(), "Thornwall", 3182);
