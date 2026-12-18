import type { Game } from "../../src/game.ts";
import { createRpg, type Character, type RpgInput } from "../../src/rpg.ts";
import type { SaveOptions } from "../../src/server/index.ts";

export const rpg = createRpg({
  revision: "camp-1",
  attributes: { power: 2, guard: 2 },
  energy: 6,
  thresholds: [10, 30],
  rewards: { arrival: 4, trial: 6, peak: 20 },
  skills: {
    blade: { cost: 1, modifiers: { power: 3 } },
    shield: { cost: 1, modifiers: { guard: 3 } },
    counter: { cost: 1, requires: ["shield"], modifiers: { power: 2 } },
  },
  abilities: {
    train: { cost: 2, cooldown: 1 },
    parry: { cost: 3, cooldown: 2, skill: "shield" },
  },
});

export const game: Game<Character, RpgInput> = {
  slots: 1,
  tickMs: 100,
  inputPolicy: "first",
  initial: rpg.initial,
  accepts: rpg.accepts,
  legal: (state, slot, input) => slot === 0 && rpg.legal(state, input),
  step(state, [input]) {
    const next = rpg.step(state, input ?? null);
    if (!next) throw new Error("Illegal camp command");
    // Only the first successful training session completes the trial.
    if (input?.kind === "use" && input.id === "train") return rpg.grant(next, "trial") ?? next;
    return next;
  },
};

export const saves: Omit<SaveOptions<Character, Character>, "store"> = {
  gameId: "camp",
  progress: state => state,
  accepts: rpg.acceptsProgress,
  restore: (_state, _slot, progress) => structuredClone(progress),
};
