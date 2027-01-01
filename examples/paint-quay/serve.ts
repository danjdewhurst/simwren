import { randomInt } from "node:crypto";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { runHost } from "../host.ts";
import { game, initial, type Move, roster, type State } from "./game.ts";

/** Host private rooms with an open roster. Tests can pass rules with a shorter tick or another start state. */
export function createPaintQuayRooms(
  options: RoomOptions<State, Move> = {},
  // Each room gets its own paint pots.
  rules = { ...game, initial: () => initial(randomInt(2 ** 32)) },
) {
  return createRoomHost(
    rules,
    {
      "/": ["text/html", "examples/paint-quay/index.html"],
      "/client.js": ["text/javascript", "dist/examples/paint-quay/client.js"],
      "/game.js": ["text/javascript", "dist/examples/paint-quay/game.js"],
      "/bot.js": ["text/javascript", "dist/examples/paint-quay/bot.js"],
      "/art.js": ["text/javascript", "dist/examples/paint-quay/art.js"],
      "/steer.js": ["text/javascript", "dist/examples/paint-quay/steer.js"],
      "/src/random.js": ["text/javascript", "dist/src/random.js"],
      "/src/predict.js": ["text/javascript", "dist/src/predict.js"],
      "/player-names.js": ["text/javascript", "dist/examples/player-names.js"],
      "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
      ...roomClientFiles("/src/client/connection.js"),
    },
    // Friends drop in during the party, so the invite lasts an hour and not five minutes.
    { inviteMs: 3_600_000, roster, ...options },
  );
}
runHost(import.meta, () => createPaintQuayRooms(), "Paint the Quay", 3185);
