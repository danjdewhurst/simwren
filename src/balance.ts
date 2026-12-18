import { parentPort, Worker, workerData } from "node:worker_threads";
import type { Game, PrivateGame } from "./game.ts";
import { runFromState } from "./testing/runner.ts";
import { createTraceRecorder, type Trace } from "./testing/trace.ts";

export interface BalanceConfig {
  gameId: string;
  rulesRevision: string;
  variants: readonly string[];
  strategies: readonly [string, string];
  firstSeed: number;
  pairs: number;
  maxTicks: number;
}

export interface Assignment {
  variant: string;
  seed: number;
  seats: readonly [string, string];
}

type Bots<View, Input> = readonly ((view: View, tick: number) => Input | null)[];
/** Export a synchronous createMatch(assignment) from a trusted ESM module. */
export type BalanceMatch<State, Input, View = State> = (
  | { game: Game<State, Input>; bots: Bots<State, Input> }
  | { game: PrivateGame<State, Input, View>; bots: Bots<View, Input> }
) & {
  done(state: State): boolean;
  outcome(state: State): { winner: 0 | 1 | null; objective: boolean };
};

type Factory = (assignment: Assignment) => BalanceMatch<unknown, unknown>;
type Job = { config: BalanceConfig; moduleUrl: string; index: number; workers: number };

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
          const { game, bots, done, outcome } = createMatch(assignment);
          if (game.slots !== 2) throw new RangeError("Use a two-seat game");
          const initial = game.initial();
          const recorder =
            pair === 0 ? createTraceRecorder(config.gameId, config.rulesRevision, initial) : undefined;
          const result = runFromState(
            game,
            { bots, done, maxTicks: config.maxTicks, onStep: recorder?.record },
            initial,
          );
          if (!result.ok && result.code !== "budget")
            throw new Error(`Tick ${result.tick}: ${result.reason}`);
          const { winner, objective } = outcome(result.state);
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

type Shard = ReturnType<typeof shard>;
if (parentPort && workerData?.simwrenBalance === import.meta.url) {
  const job: Job = workerData;
  const port = parentPort;
  void import(job.moduleUrl).then(({ createMatch }) => {
    if (typeof createMatch !== "function") throw new TypeError("Export createMatch from the balance module");
    port.postMessage(shard(job, createMatch));
  });
}

function collect(worker: Worker) {
  return new Promise<Shard>((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => reject(new Error(`Balance worker exited before results (code ${code})`)));
  });
}

function summarize(config: BalanceConfig, shards: Shard[]) {
  const matches = 2 * config.pairs;
  // Each independent observation is the mean of two correlated games in [0,1].
  const radius = Math.sqrt(Math.log(40) / (2 * config.pairs));
  function wins(count: number) {
    const rate = count / matches;
    return { wins: count, rate, interval95: [Math.max(0, rate - radius), Math.min(1, rate + radius)] };
  }
  return config.variants.map((variant, i) => {
    const parts = shards.map(rows => {
      const row = rows[i];
      if (!row) throw new Error("Missing balance result");
      return row;
    });
    const first = parts[0];
    if (!first) throw new Error("Missing balance samples");
    const total = (key: keyof Shard[number]["counts"]) =>
      parts.reduce((sum, row) => sum + row.counts[key], 0);
    const objectives = total("objectives");
    return {
      variant,
      matches,
      seats: [wins(total("seat0")), wins(total("seat1"))],
      strategies: [wins(total("strategy0")), wins(total("strategy1"))],
      draws: total("draws"),
      timeouts: total("timeouts"),
      objectives,
      objectiveRate: objectives / matches,
      meanTicks: total("ticks") / matches,
      samples: first.samples,
    };
  });
}

/** Run both seat orders for every seed and variant. Only performance varies with worker count. */
export async function runBalance(moduleUrl: URL, config: BalanceConfig, workers = 1) {
  const started = performance.now();
  const { firstSeed, pairs, maxTicks, variants, strategies } = config;
  if (!Number.isInteger(workers) || workers < 1 || workers > 64) throw new RangeError("Use 1 to 64 workers");
  if (
    !Number.isSafeInteger(firstSeed) ||
    firstSeed < 0 ||
    !Number.isSafeInteger(pairs) ||
    pairs < 1 ||
    firstSeed + pairs > 2 ** 32
  )
    throw new RangeError("Use a positive pair count and unsigned 32-bit seeds");
  if (!Number.isSafeInteger(maxTicks) || maxTicks < 1 || !Number.isSafeInteger(maxTicks * pairs * 2))
    throw new RangeError("Use a positive tick budget with a safe integer total");
  if (
    !Array.isArray(variants) ||
    !variants.length ||
    new Set(variants).size !== variants.length ||
    !Array.isArray(strategies) ||
    strategies.length !== 2 ||
    [config.gameId, config.rulesRevision, ...variants, ...strategies].some(
      name => typeof name !== "string" || !name.trim(),
    )
  )
    throw new TypeError("Specify game ID, revision, distinct variants and two strategy names");
  const snapshot: BalanceConfig = {
    gameId: config.gameId,
    rulesRevision: config.rulesRevision,
    firstSeed,
    pairs,
    maxTicks,
    variants: [...variants],
    strategies: [strategies[0], strategies[1]],
  };
  const pool: Worker[] = [];
  workers = Math.min(workers, pairs);
  let shards: Shard[];
  try {
    for (let index = 0; index < workers; index++) {
      const job: Job = { moduleUrl: moduleUrl.href, config: snapshot, index, workers };
      pool.push(
        new Worker(new URL(import.meta.url), { workerData: { ...job, simwrenBalance: import.meta.url } }),
      );
    }
    shards = await Promise.all(pool.map(collect));
  } finally {
    await Promise.all(pool.map(worker => worker.terminate()));
  }
  const results = summarize(snapshot, shards);
  const elapsedMs = performance.now() - started;
  const matches = pairs * 2 * results.length;
  return {
    version: 1 as const,
    config: snapshot,
    matches,
    results,
    performance: { workers, elapsedMs, matchesPerSecond: (matches * 1000) / elapsedMs },
  };
}
