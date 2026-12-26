import assert from "node:assert/strict";
import { parentPort, workerData } from "node:worker_threads";
import { courier } from "../examples/lantern-yard/bot.ts";
import { game } from "../examples/lantern-yard/game.ts";
import { roundTicks, tickMs } from "../examples/lantern-yard/timing.ts";

export interface Result {
  winner: number | null;
  hits: number;
  seconds: number;
  side: number;
}

/** Two bots play both sides. The match must end, and nobody may stand in one place against their will. */
function match(seed: number, rounds = 2) {
  const bots = [courier(0, seed), courier(1, seed)];
  let state = game.initial();
  const results: Result[] = [];
  for (let tick = 0; results.length < rounds; tick++) {
    assert(tick < rounds * 2 * roundTicks, `Seed ${seed} does not end`);
    const before = state.view.restIn;
    state = game.step(
      state,
      bots.map((bot, slot) => bot(game.view(state, slot), tick)),
    );
    const { winner, restIn, scores, clock, round } = state.view;
    if (before || !restIn) continue;
    results.push({
      winner,
      hits: scores.reduce((a, b) => a + b),
      seconds: ((roundTicks - clock) * tickMs) / 1000,
      side: ((winner ?? 0) + round) % 2,
    });
  }
  return results;
}

parentPort?.postMessage((workerData as number[]).flatMap(seed => match(seed)));
