import type { RoomOptions } from "../../src/server/rooms.ts";
import type { Input, State } from "./game.ts";

// Preserve the tether during a disconnect. A new partner joins at the survivor.
export const roster: NonNullable<RoomOptions<State, Input>["roster"]> = (state, slot, change) => {
  const partner = state.players[1 - slot];
  if (!partner || !state.players[slot]) throw new RangeError("Unknown Burrowbound seat.");
  return {
    ...state,
    players: state.players.map((p, i) =>
      i !== slot || change !== "joined" || !state.tick
        ? p
        : { x: partner.x, y: partner.y, hp: 3 + state.rank },
    ),
  };
};
