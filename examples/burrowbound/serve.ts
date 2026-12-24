import type { Game } from "../../src/game.ts";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game, type Input, type State } from "./game.ts";

/** Host Burrowbound. Tests can pass rules with another start state. */
export function createBurrowboundHost(rules: Game<State, Input> = game) {
  return createHost(rules, {
    "/": ["text/html", "examples/burrowbound/index.html"],
    "/client.js": ["text/javascript", "dist/examples/burrowbound/client.js"],
    "/game.js": ["text/javascript", "dist/examples/burrowbound/game.js"],
    "/art.js": ["text/javascript", "dist/examples/burrowbound/art.js"],
    "/walk.js": ["text/javascript", "dist/examples/walk.js"],
    "/src/client/audio.js": ["text/javascript", "dist/src/client/audio.js"],
    "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
    "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
  });
}
runHost(import.meta, () => createBurrowboundHost(), "Burrowbound", 3180);
