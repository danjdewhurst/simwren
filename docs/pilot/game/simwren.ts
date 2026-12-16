import { randomUUID } from "node:crypto";
import { defineProject, type Project } from "simwren/project";
import { createHost } from "simwren/server";
import { game, type State, type Move } from "./game.ts";

function keeper(slot: 0 | 1) {
  return (state: State): Move | null =>
    state.targets && {
      match: state.match,
      stage: state.score,
      direction: state.targets[slot],
    };
}

const project = defineProject(game, {
  gameId: "beacon-link",
  rulesRevision: "1",
  bots: [keeper(0), keeper(1)],
  maxTicks: 6,
  done: state => state.targets === null,
  report: state => ({ score: state.score }),
});

export default {
  ...project,
  createHost(files) {
    const live = { ...game, initial: () => ({ ...game.initial(), match: randomUUID() }) };
    return createHost(live, files);
  },
} satisfies Project<State, Move>;
