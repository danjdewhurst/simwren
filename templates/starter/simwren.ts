import { randomUUID } from "node:crypto";
import { defineProject, type Project } from "simwren/project";
import { createHost } from "simwren/server";
import { game, type State, type Move } from "./game.ts";

const project = defineProject(game, {
  gameId: "last-light",
  rulesRevision: "1",
  bots: [
    (state): Move | null =>
      state.turn === 0 ? { match: state.match, step: state.step, take: state.lights >= 2 ? 2 : 1 } : null,
    (state): Move | null => (state.turn === 1 ? { match: state.match, step: state.step, take: 1 } : null),
  ],
  maxTicks: 11,
  done: state => state.winner !== null,
  report: state => ({ winner: state.winner }),
});

// Keep roster identifiers outside the deterministic bot match.
export default {
  ...project,
  createHost(files) {
    const live = { ...game, initial: () => ({ ...game.initial(), match: randomUUID() }) };
    return createHost(live, files);
  },
} satisfies Project<State, Move>;
