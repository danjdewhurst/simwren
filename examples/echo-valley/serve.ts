import { trailFiles } from "../trail-files.ts";
import { requireLocalHost } from "../../src/server.ts";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { runHost } from "../host.ts";
import { game, type State, type Move } from "./game.ts";

const files = trailFiles(
  "echo-valley",
  ["display", "sound"],
  ["input", "world3d", "dynamics3d", "trig", "client/spatial3d", "client/audio", "predict"],
);

export function createValleyHost(capture?: Parameters<typeof createHost<State, Move>>[2]) {
  const host = createHost(game, files, capture);
  requireLocalHost(host.server);
  return host;
}

export function createValleyRooms(options: RoomOptions<State, Move> = {}) {
  const host = createRoomHost(game, { ...files, ...roomClientFiles("/src/client/connection.js") }, options);
  requireLocalHost(host.server);
  return host;
}

runHost(import.meta, createValleyHost, "Echo Valley", 3183);
