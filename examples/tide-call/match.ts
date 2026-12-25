import { replayTrace } from "../../src/testing/replay.ts";
import { runBots } from "../../src/testing/runner.ts";
import { createTraceRecorder } from "../../src/testing/trace.ts";
import { bots } from "./bot.ts";
import { type Command, createTideCall, type Deal, defaultSeed } from "./game.ts";
import { gameId, rulesRevision } from "./revision.ts";

/** The trace and result include both hands. Only share them with the developer. */
export function runTideCallMatch(seed = defaultSeed, maxTicks = 5) {
  const game = createTideCall(seed);
  const recorder = createTraceRecorder<Deal, Command>(gameId, rulesRevision, game.initial());
  const result = runBots(game, {
    bots,
    maxTicks,
    done: state => state.winner !== null,
    onStep: recorder.record,
  });
  const trace = recorder.snapshot();
  const repeatable = replayTrace(game, trace, rulesRevision).ok;
  const {
    ticks,
    state: { scores, winner },
  } = result;
  const summary = { ok: result.ok && repeatable, repeatable, seed, ticks, scores, winner };
  return { result, trace, summary };
}
