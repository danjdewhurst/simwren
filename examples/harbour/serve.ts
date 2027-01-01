import { requireLocalHost } from "../../src/server.ts";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { runHost } from "../host.ts";
import { sceneFiles } from "../trail-files.ts";
import { game, type Move, type State } from "./game.ts";

const files = sceneFiles(
  "harbour",
  ["client", "scene", "town", "game", "prediction"],
  ["input", "vehicles", "trig", "dynamics3d", "world3d", "predict"],
);
files["/player-names.js"] = ["text/javascript", "dist/examples/player-names.js"];

export function createHarbourHost(capture?: Parameters<typeof createHost<State, Move>>[2]) {
  const host = createHost(game, files, capture);
  requireLocalHost(host.server);
  return host;
}

export function createHarbourRooms(options: RoomOptions<State, Move> = {}) {
  const host = createRoomHost(game, { ...files, ...roomClientFiles("/src/client/connection.js") }, options);
  requireLocalHost(host.server);
  return host;
}

runHost(import.meta, createHarbourHost, "Harbour Run", 3186);
