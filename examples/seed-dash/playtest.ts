import { runSeedDashMatch } from "./match.ts";

const { result, summary } = runSeedDashMatch();
console.log(JSON.stringify(summary));
if (!result.ok) console.error(`Tick ${result.tick}: ${result.reason}`);
if (!summary.ok) process.exitCode = 1;
