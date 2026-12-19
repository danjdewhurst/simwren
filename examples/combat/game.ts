import { createCombat } from "../../src/combat.ts";

const body = { half: { x: 0.25, y: 1, z: 0.25 }, layer: 1, health: 10 };
const weapon = { cooldown: 2, damage: 5, range: 12, mask: 3 };
export const game = createCombat({
  tickMs: 50,
  maxDelay: 2,
  fighters: [
    { ...body, center: { x: 0, y: 0, z: 0 }, weapon: { ...weapon, kind: "projectile", speed: 5 } },
    { ...body, center: { x: 8, y: 0, z: 0 }, weapon: { ...weapon, kind: "hitscan" } },
  ],
});
export const fire = (tick: number, x: number) => ({ tick, aim: { x, y: 0, z: 0 } });

/** Trial: fire once along the first trigger press, ignoring later aim changes. */
export const trigger = {
  limit: 8,
  select(commands: readonly (ReturnType<typeof fire> & { pressed: boolean })[]) {
    return commands.find(c => c.pressed) ?? null;
  },
};
