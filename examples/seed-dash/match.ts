import { simulate } from "../../src/game.ts";
import { runBots } from "../../src/testing/runner.ts";
import { createTraceRecorder } from "../../src/testing/trace.ts";
import { type Field, game, type Point } from "./game.ts";
import { gameId, rulesRevision } from "./revision.ts";

/**
 * Run and replay one bot match. The budget counts steps and defaults to 500.
 * The trace contains completed steps. A runner failure gives the tick and reason in result.
 * summary.ok requires both a completed match and an identical final state on replay.
 */
export function runSeedDashMatch(maxTicks = 500) {
  const initialState = game.initial();
  const recorder = createTraceRecorder<Field, Point>(gameId, rulesRevision, initialState);
  const result = runBots(
    { ...game, initial: () => initialState },
    {
      // One bot reacts immediately. Its opponent samples the field every third tick from tick 1.
      bots: [state => state.seed, (state, tick) => (tick % 3 === 1 ? state.seed : null)],
      maxTicks,
      done: state => state.winner !== null,
      onStep: recorder.record,
    },
  );

  const { state, ticks } = result;
  const trace = recorder.snapshot();
  const replay = simulate(
    game,
    trace.steps.map(step => step.inputs),
  );
  const repeatable = JSON.stringify(replay) === JSON.stringify(state);
  const summary = {
    ok: repeatable && result.ok,
    repeatable,
    ticks,
    winner: state.winner,
    scores: state.birds.map(b => b.score),
  };
  return { result, trace, summary };
}
