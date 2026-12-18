import { runBalance } from "../../src/balance.ts";
import { replayTrace } from "../../src/testing/index.ts";
import { createMatch } from "./race.ts";

const report = await runBalance(
  new URL(import.meta.url.endsWith(".ts") ? "./race.ts" : "./race.js", import.meta.url),
  {
    gameId: "race",
    rulesRevision: "1",
    variants: ["control", "head-start"],
    strategies: ["steady", "burst"],
    firstSeed: 1,
    pairs: 1000,
    maxTicks: 16,
  },
  Number(process.argv[2] ?? 2),
);

for (const row of report.results) {
  for (const { assignment, trace } of row.samples) {
    const replay = replayTrace(createMatch(assignment).game, trace, report.config.rulesRevision);
    if (!replay.ok) throw new Error(`Replay failed at tick ${replay.tick}`);
  }
}
console.log(JSON.stringify(report, null, 2));
