import { randomBytes } from "node:crypto";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { createTideCall, defaultSeed } from "./game.ts";

export function createTideCallHost() {
  // Only initial depends on the seed. The room calls it again on every join and departure.
  const game = {
    ...createTideCall(defaultSeed),
    initial: () => createTideCall(randomBytes(32).toString("hex")).initial(),
  };
  return createHost(game, {
    "/": ["text/html", "examples/tide-call/index.html"],
    "/client.js": ["text/javascript", "dist/examples/tide-call/client.js"],
    "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
    "/ui.css": ["text/css", "examples/tide-call/ui.css"],
    "/sea.webp": ["image/webp", "examples/tide-call/sea.webp"],
    "/coast.webp": ["image/webp", "examples/tide-call/coast.webp"],
    "/cards.webp": ["image/webp", "examples/tide-call/cards.webp"],
  });
}

runHost(import.meta, createTideCallHost, "Tide Call", 3178);
