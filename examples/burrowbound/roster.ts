import { game, type State } from "./game.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import type { Input } from "./game.ts";

// The absent partner waits at the entrance. A fresh seat gets a new character,
// while a returning partner keeps their health. The shared purse stays intact.
export const roster: NonNullable<RoomOptions<State, Input>["roster"]> = (state, slot, change) => {
  const spawn = game.initial().players[slot];
  if (!spawn) throw new RangeError("Unknown Burrowbound seat.");
  return {
    ...state,
    players: state.players.map((p, i) =>
      i !== slot ? p : { ...spawn, hp: change === "joined" ? 3 + state.rank : p.hp },
    ),
  };
};
