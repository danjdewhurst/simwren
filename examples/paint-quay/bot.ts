import { bare, cellOf, columns, type Move, slots, type View } from "./game.ts";

/** Walk to the nearest bare tile. A pot is worth a longer walk, and the paint of a rival a shorter one. */
function painter(slot: number) {
  return (view: View): Move | null => {
    const me = view.players[slot];
    if (!me?.active || view.rest) return null;
    const pots = new Set(view.pots.map(cellOf));
    let best: { x: number; y: number; cost: number } | undefined;
    [...view.owners].forEach((owner, cell) => {
      if (owner === String(slot) && !pots.has(cell)) return;
      const x = cell % columns;
      const y = Math.floor(cell / columns);
      const steps = Math.abs(x - me.x) + Math.abs(y - me.y);
      if (!steps) return;
      // The last part makes each bot prefer other tiles at the same distance.
      const extra = pots.has(cell) ? -5 : owner === bare ? 0 : 4;
      const cost = steps + extra + ((cell * 5 + slot * 3) % slots) / slots;
      if (!best || cost < best.cost) best = { x, y, cost };
    });
    if (!best) return null;
    const { x, y } = best;
    const across = x !== me.x && (slot % 2 === 0 || y === me.y);
    if (across) return x > me.x ? "right" : "left";
    return y > me.y ? "down" : "up";
  };
}
export const bots = Array.from({ length: slots }, (_, slot) => painter(slot));
