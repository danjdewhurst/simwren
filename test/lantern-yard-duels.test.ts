import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { Worker } from "node:worker_threads";
import type { Result } from "./lantern-yard-duel.ts";

test("bots finish every duel with a hit every few seconds, and no seat or side wins too often", {
  timeout: 240_000,
}, async t => {
  const workers: Worker[] = [];
  t.after(() => Promise.all(workers.map(worker => worker.terminate())));
  // The physics takes nearly all of the time, so it runs on four threads.
  const parts = await Promise.all(
    [0, 4, 8, 12].map(async first => {
      const workerData = [0, 1, 2, 3].map(offset => first + offset);
      const worker = new Worker(new URL("./lantern-yard-duel.ts", import.meta.url), { workerData });
      workers.push(worker);
      const [results] = (await once(worker, "message")) as [Result[]];
      return results;
    }),
  );
  const results = parts.flat();
  assert.equal(results.length, 32);
  const times = results.map(({ seconds }) => seconds).sort((a, b) => a - b);
  const hits = results.reduce((sum, result) => sum + result.hits, 0);
  const pace = times.reduce((a, b) => a + b) / hits;
  const seat = results.filter(({ winner }) => winner === 0).length;
  const side = results.filter(result => result.side === 0).length;
  t.diagnostic(`${results.length} duels: median ${times[16]} s, longest ${times.at(-1)} s`);
  t.diagnostic(`a hit every ${pace.toFixed(1)} s, Coral won ${seat}, the right side won ${side}`);
  assert(pace > 1.5 && pace < 8, `A hit every ${pace} s`);
  // An even game leaves this range in about 1 of 1000 sets of 32 duels.
  for (const wins of [seat, side]) assert(wins >= 7 && wins <= 25, `${wins} of 32`);
});
