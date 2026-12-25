import { randomBytes } from "node:crypto";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import type { Command, Deal } from "./game.ts";
import { runHost } from "../host.ts";
import { createTideCall, defaultSeed } from "./game.ts";

// Only initial depends on the seed. Each new live match gets a fresh deal.
const game = {
  ...createTideCall(defaultSeed),
  initial: () => createTideCall(randomBytes(32).toString("hex")).initial(),
};

const files: Parameters<typeof createHost>[1] = {
  "/": ["text/html", "examples/tide-call/index.html"],
  "/client.js": ["text/javascript", "dist/examples/tide-call/client.js"],
  "/bot.js": ["text/javascript", "dist/examples/tide-call/bot.js"],
  "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  "/ui.css": ["text/css", "examples/tide-call/ui.css"],
  "/sea.webp": ["image/webp", "examples/tide-call/sea.webp"],
  "/coast.webp": ["image/webp", "examples/tide-call/coast.webp"],
  "/cards.webp": ["image/webp", "examples/tide-call/cards.webp"],
};

export function createTideCallHost() {
  return createHost(game, files);
}

export function createTideCallRooms(options: RoomOptions<Deal, Command> = {}, extra: typeof files = {}) {
  return createRoomHost(
    game,
    { ...files, ...extra, ...roomClientFiles("/src/client/connection.js") },
    {
      verifyScore: (before, after, slot) => (after.scores[slot] ?? 0) > (before.scores[slot] ?? 0),
      ...options,
    },
  );
}

runHost(import.meta, createTideCallHost, "Tide Call", 3178);
