import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { createCapture } from "./capture.ts";
import { game } from "./game.ts";

export function createSeedDashHost() {
  return createHost(
    game,
    {
      "/": ["text/html", "examples/seed-dash/index.html"],
      "/client.js": ["text/javascript", "dist/examples/seed-dash/client.js"],
      "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
      "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
      "/game.js": ["text/javascript", "dist/examples/seed-dash/game.js"],
    },
    process.env.SIMWREN_CAPTURE === "1" ? createCapture() : undefined,
  );
}

runHost(import.meta, createSeedDashHost, "Seed Dash", 3177);
