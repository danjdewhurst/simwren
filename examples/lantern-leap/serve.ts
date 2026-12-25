import { requireLocalHost } from "../../src/server.ts";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { runHost } from "../host.ts";
import { game, type State } from "./game.ts";
import type { Move } from "./motion.ts";

const files: Record<string, [string, string]> = { "/": ["text/html", "examples/lantern-leap/index.html"] };
for (const module of ["client", "scene", "art", "prediction", "game", "levels", "motion"])
  files[`/${module}.js`] = ["text/javascript", `dist/examples/lantern-leap/${module}.js`];
for (const module of ["game", "input", "level", "physics", "predict", "client/ui", "client/connection"])
  files[`/src/${module}.js`] = ["text/javascript", `dist/src/${module}.js`];

export function createLeapHost(
  capture?: Parameters<typeof createHost<State, Move>>[2],
  // A test can start in a later level.
  rules = game,
) {
  const host = createHost(rules, files, capture);
  requireLocalHost(host.server);
  return host;
}

export function createLeapRooms(options: RoomOptions<State, Move> = {}) {
  const host = createRoomHost(game, { ...files, ...roomClientFiles("/src/client/connection.js") }, options);
  requireLocalHost(host.server);
  return host;
}

runHost(import.meta, createLeapHost, "Lantern Leap", 3188);
