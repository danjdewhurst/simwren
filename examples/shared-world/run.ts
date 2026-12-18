import { openWorld, type WorldRules } from "../../src/server/index.ts";

interface Garden {
  tick: number;
  plots: { id: string; fruit: number }[];
}

function player(value: unknown): value is string {
  return typeof value === "string" && /^[a-z]{1,24}$/.test(value);
}

// The headless host supplies a trusted identity for each session.
const garden: WorldRules<Garden, string> = {
  schema: 1,
  initial: () => ({ tick: 0, plots: [] }),
  acceptsState(value): value is Garden {
    if (!value || typeof value !== "object" || !("tick" in value) || !("plots" in value)) return false;
    const { tick, plots } = value;
    return (
      typeof tick === "number" &&
      Number.isSafeInteger(tick) &&
      tick >= 0 &&
      Array.isArray(plots) &&
      plots.every(
        plot =>
          plot &&
          typeof plot.id === "string" &&
          /^plot\/[a-z]{1,24}$/.test(plot.id) &&
          Number.isSafeInteger(plot.fruit) &&
          plot.fruit > 0,
      ) &&
      new Set(plots.map(plot => plot.id)).size === plots.length
    );
  },
  acceptsChange: player,
  apply({ tick, plots }, name) {
    const id = "plot/" + name;
    const found = plots.some(plot => plot.id === id);
    return {
      tick: tick + 1,
      plots: found
        ? plots.map(plot => (plot.id === id ? { id, fruit: plot.fruit + 1 } : plot))
        : [...plots, { id, fruit: 1 }],
    };
  },
};

const [, , directory, ...sessions] = process.argv;
if (!directory || !sessions.every(player))
  throw new Error("Supply a private directory and optional lowercase player names.");
const world = await openWorld(directory, "garden", garden);
try {
  for (const name of sessions) await world.commit(world.snapshot().revision, name);
  console.log(JSON.stringify(world.snapshot()));
} finally {
  await world.close();
}
