import { cost, entries, type Move, nest, refusal, routes, type State } from "./game.ts";

/** Build where the beetles walk, on the tile that adds the most steps to their routes. */
function builder(slot: number) {
  return (state: State, tick: number): Move | null => {
    // Take turns, so both bots do not choose the same tile.
    if (tick % 2 !== slot || (state.coins[slot] ?? 0) < cost) return null;
    const cells = state.thorns.map(thorn => thorn.cell);
    const walk = routes(cells);
    const trail = new Set<number>();
    for (const entry of entries)
      for (let cell = walk(entry).next; cell >= 0 && cell !== nest; cell = walk(cell).next) trail.add(cell);
    let best: { cell: number; steps: number } | undefined;
    for (const cell of trail) {
      if (refusal(state, slot, cell)) continue;
      const longer = routes([...cells, cell]);
      const steps = entries.reduce((sum, entry) => sum + longer(entry).distance, 0);
      if (!best || steps > best.steps) best = { cell, steps };
    }
    return best ? { build: best.cell } : null;
  };
}
export const bots = [builder(0), builder(1)];
