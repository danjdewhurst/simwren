import { randomBytes } from "node:crypto";
import { roomClientFiles } from "../../src/server/client-files.ts";
import { createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { runHost } from "../host.ts";
import { game, initial, type Move, roster, type State, secretDeck } from "./game.ts";
import { words } from "./words.ts";

/** A player who knows a few draws of `simwren/random` can compute the next ones. The words are a secret. */
export const secretRules: typeof game = {
  ...game,
  initial() {
    const secret = randomBytes(32).toString("hex");
    return initial(secretDeck(words, secret, 0), 0, secret);
  },
};

/** Host private rooms with an open roster. Tests can pass rules with a shorter turn or another start state. */
export function createFoggyPaneRooms(options: RoomOptions<State, Move> = {}, rules = secretRules) {
  return createRoomHost(
    rules,
    {
      "/": ["text/html", "examples/foggy-pane/index.html"],
      "/client.js": ["text/javascript", "dist/examples/foggy-pane/client.js"],
      "/ink.js": ["text/javascript", "dist/examples/foggy-pane/ink.js"],
      "/outbox.js": ["text/javascript", "dist/examples/foggy-pane/outbox.js"],
      "/pen.js": ["text/javascript", "dist/examples/foggy-pane/pen.js"],
      "/art.js": ["text/javascript", "dist/examples/foggy-pane/art.js"],
      "/player-names.js": ["text/javascript", "dist/examples/player-names.js"],
      "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
      ...roomClientFiles("/src/client/connection.js"),
    },
    // Friends drop in during the party, so the invite lasts an hour and not five minutes.
    { inviteMs: 3_600_000, partial: true, roster, ...options },
  );
}
runHost(import.meta, () => createFoggyPaneRooms(), "Foggy Pane", 3187);
