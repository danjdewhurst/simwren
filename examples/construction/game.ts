import { construction, type Edit, isEdit, type Structure } from "../../src/construction.ts";
import type { Game } from "../../src/game.ts";

export const width = 10,
  height = 6,
  limit = 12;
export const site = construction(width, height, 2, limit);
export const game: Game<Structure, Edit> = {
  slots: 2,
  tickMs: 100,
  accepts: isEdit,
  initial: () => ({ version: 1, parts: [] }),
  legal: (state, slot, input) => !!site.preview(state, slot, input).next,
  step(state, inputs) {
    let next = { ...state };
    for (const [slot, input] of inputs.entries()) {
      if (input) next = site.preview(next, slot, input).next ?? next;
    }
    return next;
  },
};
