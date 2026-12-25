import type { Move, View } from "./game.ts";
import { encode, grid, slots } from "./ink.ts";
import { words } from "./words.ts";

/** Draw a slow spiral, or try each word that has the shown lengths. A bot sees only the view of its own slot. */
function bot(slot: number) {
  return (view: View, tick: number): Move | null => {
    if (view.phase === "lobby" || view.phase === "final") return slot === 0 ? "start" : null;
    if (view.phase !== "draw" || view.found[slot]) return null;
    const command = { turn: view.turn, n: view.sent };
    if (slot === view.drawer) {
      if (view.sent > 60) return null;
      const line = Array.from({ length: 8 }, (_, i) => {
        const angle = (view.sent * 8 + i) / 12;
        const reach = grid * (0.05 + angle / 110);
        return {
          x: Math.round(grid / 2 + reach * Math.cos(angle)),
          y: Math.round(grid / 2 + reach * Math.sin(angle)),
        };
      });
      return { ...command, line: encode(line), wide: false, more: view.sent % 20 > 0 };
    }
    // The room takes one guess of a player in ten ticks, so the bots take turns.
    if (tick % 12 !== slot) return null;
    const options = words.filter(
      word =>
        word
          .split(" ")
          .map(part => part.length)
          .join() === view.letters.join(),
    );
    const guess = options[(view.sent * 3 + slot) % options.length];
    return guess ? { ...command, guess } : null;
  };
}
export const bots = Array.from({ length: slots }, (_, slot) => bot(slot));
