import type { Command, View } from "./game.ts";

/**
 * Play the strongest available card for this tide. Both players decide before either reveal. After the
 * match, agree to a rematch only when the other player asks for one.
 */
function player(slot: number) {
  return ({ actions, tide, winner, rematch, dealId }: View): Command | null => {
    if (winner !== null) return rematch[1 - slot] && !rematch[slot] ? { dealId, rematch: true } : null;
    return actions.at(tide === "flood" ? -1 : 0) ?? null;
  };
}
export const bots = [player(0), player(1)];
