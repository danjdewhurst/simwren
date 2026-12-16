import { defineProject } from "../../../src/project.ts";
import { type CrateDropState, game, type Push, settled } from "./game.ts";

// Each bot pushes its crate toward the other crate once the crate lands.
const bot =
  (slot: number, push: Push["push"]) =>
  (state: CrateDropState): Push | null =>
    game.legal?.(state, slot, { push }) ? { push } : null;

export default defineProject(game, {
  gameId: "crate-drop",
  rulesRevision: "1",
  bots: [bot(0, 1), bot(1, -1)],
  maxTicks: 200,
  done: settled,
  report: state => ({ hits: state.hits, crates: state.crates.map(({ x, y }) => ({ x, y })) }),
});
