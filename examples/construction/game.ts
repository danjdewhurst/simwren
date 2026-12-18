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

// Each roster has its own command namespace. Keep the counter outside the replay rules.
export type Yard = Structure & { match: number };
export type Request = { match: number; edit: Edit };
export function hostedYard(): Game<Yard, Request> {
  let serial = 0;
  return {
    slots: game.slots,
    tickMs: game.tickMs,
    initial: () => ({ ...game.initial(), match: ++serial }),
    accepts(value): value is Request {
      return (
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.keys(value).length === 2 &&
        Object.prototype.propertyIsEnumerable.call(value, "match") &&
        Object.prototype.propertyIsEnumerable.call(value, "edit") &&
        "match" in value &&
        Number.isSafeInteger(value.match) &&
        "edit" in value &&
        isEdit(value.edit)
      );
    },
    legal: (state, slot, input) =>
      input.match === state.match && !!site.preview(state, slot, input.edit).next,
    step: (state, inputs) => ({
      ...game.step(
        state,
        inputs.map(input => (input?.match === state.match ? input.edit : null)),
      ),
      match: state.match,
    }),
  };
}
