import { parentPort, workerData } from "node:worker_threads";
import type { Assignment, BalanceConfig, BalanceMatch } from "./balance.ts";
import { runFromState } from "./testing/runner.ts";
import { createTraceRecorder, type Trace, validateJson } from "./testing/trace.ts";

type Factory = (assignment: Assignment) => BalanceMatch<unknown, unknown>;
export type Job = { config: BalanceConfig; moduleUrl: string; index: number; workers: number };

function shard(job: Job, createMatch: Factory) {
  const { config, index, workers } = job;
  return config.variants.map(variant => {
    const counts = {
      seat0: 0,
      seat1: 0,
      strategy0: 0,
      strategy1: 0,
      draws: 0,
      timeouts: 0,
      objectives: 0,
      ticks: 0,
    };
    const samples: { assignment: Assignment; trace: Trace }[] = [];
    for (let pair = index; pair < config.pairs; pair += workers) {
      for (const mirror of [false, true]) {
        const [a, b] = config.strategies;
        const assignment: Assignment = {
          variant,
          seed: config.firstSeed + pair,
          seats: mirror ? [b, a] : [a, b],
        };
        try {
          const match = createMatch({ ...assignment, seats: [...assignment.seats] });
          const { game, bots } = match;
          if (game.slots !== 2) throw new RangeError("Use a two-seat game");
          const initial = game.initial();
          validateJson(initial, "$.initialState");
          const recorder =
            pair === 0 ? createTraceRecorder(config.gameId, config.rulesRevision, initial) : undefined;
          let steps = 0;
          const result = runFromState(
            game,
            {
              bots,
              done: state => {
                const complete = match.done(state);
                if (typeof complete !== "boolean") throw new TypeError("Return a boolean from done");
                return complete;
              },
              maxTicks: config.maxTicks,
              onStep(inputs, state) {
                // Any seed can give a value such as NaN, which most comparisons count for one seat.
                if (recorder) recorder.record(inputs, state);
                else validateJson(state, `$.steps[${steps}].expectedState`);
                steps++;
              },
            },
            initial,
            // A bot that edits its view changes the match. The comparison is slow, so check only the samples.
            // No match runs in a live room, so rules can stop at the end.
            pair === 0 ? "mutations" : undefined,
          );
          if (!result.ok && result.code !== "budget")
            throw new Error(`Tick ${result.tick}: ${result.reason}`);
          const { winner, objective } = match.outcome(result.state);
          if ((winner !== null && winner !== 0 && winner !== 1) || typeof objective !== "boolean")
            throw new TypeError("Invalid match outcome");
          counts.ticks += result.ticks;
          if (objective) counts.objectives++;
          if (!result.ok) counts.timeouts++;
          else if (winner === null) counts.draws++;
          else {
            if (winner === 0) counts.seat0++;
            else counts.seat1++;
            if ((winner === 0) !== mirror) counts.strategy0++;
            else counts.strategy1++;
          }
          if (recorder) samples.push({ assignment, trace: recorder.snapshot() });
        } catch (cause) {
          throw new Error(
            `Check ${JSON.stringify(assignment)}: ${cause instanceof Error ? cause.message : "match failed"}`,
            { cause },
          );
        }
      }
    }
    return { counts, samples };
  });
}

export type Shard = ReturnType<typeof shard>;
const job: Job = workerData;
if (!parentPort) throw new Error("Run balance jobs in a worker");
try {
  const { createMatch } = await import(job.moduleUrl);
  if (typeof createMatch !== "function") throw new TypeError("Export createMatch from the balance module");
  parentPort.postMessage({ type: "simwren:balance:result", rows: shard(job, createMatch) });
} catch (error) {
  parentPort.postMessage({
    type: "simwren:balance:result",
    error: error instanceof Error ? error.message : "Balance module failed",
  });
}
