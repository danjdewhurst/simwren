# Compare two-player rules

Balance compares two strategies in both seats. To measure one set of bots on many seeds, for a game with any number of players, use [`simwren sweep`](sdk-projects.md#sweep-many-seeds).

From a checkout with Node 24+ and `npm ci`, save a report with one or both runs.

<!-- guide: checkout -->
```sh
umask 077
mkdir -p .simwren/traces
npm run --silent balance -- 1 > .simwren/traces/serial.json
npm run --silent balance -- 3 > .simwren/traces/parallel.json
```

The [race example](https://github.com/danjdewhurst/simwren/tree/main/examples/balance) varies the finish line from 12 to 30 units by seed. Steady moves two units each tick. Burst alternates three and one. Both strategies race twice per seed, once in each seat. The control starts both at zero. The second variant gives seat 0 four extra units. The leader at the first crossing wins. Equal distances draw.

With seeds 1 through 1,000 and a 16-tick limit, the expected report is:

| Variant | Matches | Seat 0 wins | Seat 1 wins | Draws | Mean ticks | Finish reached |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| control | 2,000 | 738 | 738 | 524 | 10.534 | 100% |
| head-start | 2,000 | 2,000 | 0 | 0 | 8.64 | 100% |

The control has equal seat rates despite Burst winning 73.8% of matches. With the head start, each strategy wins 50% but the seat decides every match. Compare both breakdowns before you change a rule.

## Use your own rules

Save the game module as `match.ts`. Import the optional Node entry in a separate driver.

<!-- guide: balance -->
```ts
import { runBalance } from "simwren/balance";

const report = await runBalance(new URL("./match.ts", import.meta.url), {
  gameId: "race", rulesRevision: "1",
  variants: ["control", "head-start"], strategies: ["steady", "burst"],
  firstSeed: 1, pairs: 1000, maxTicks: 16,
}, 2);
```

Export a synchronous `createMatch({ variant, seed, seats }: Assignment)` from the trusted ESM module. Import types `Assignment` and `BalanceMatch<State, Input, View>` from `simwren/balance`. Return a fresh match with these fields:

- `game` supplies two-slot public or private rules. Use the seed to initialize the game and any random bot choices. Pin the module revision, including strategy definitions, with the saved configuration. Every state must be plain JSON with finite numbers. A value such as `NaN` or `-0` stops the batch on any seed. Return fresh state from `step`. Avoid mutable module state. Workers reuse modules and can run seeds in different orders.
- `bots` contains two functions in the assigned seat order. Each receives the player view and one-based tick and returns a command or null. The SDK checks each command before the step. A public view is the match state itself, so a bot must copy it before a change such as a sort. The batch stops if a bot or the rules edit the existing state in a first-seed match. That check is slow, so the other seeds skip it.
- `done(state)` runs at tick zero and after each step, including the last allowed step.
- `outcome(state)` returns `{ winner, objective }` even on timeout. Winner is seat 0, seat 1 or null for a draw. The SDK ignores the winner on timeout. Objective is a boolean for a game-specific goal, independent of the winner.

Supply nonblank names, distinct variants and two strategy labels. The strategy columns follow the original configuration order. Each variant uses the same consecutive unsigned 32-bit seeds from firstSeed. Use positive integers for pairs and maxTicks with a safe integer total tick budget per variant. Workers default to one, accept 1–64 and stop at the pair count. Invalid configuration, rejected commands and module errors reject the whole promise. The tick limit cannot interrupt a callback that hangs. Workers execute trusted code with process privileges.

## Read and replay a report

Version 1 counts wins, completed draws and timeouts separately. All rates and mean duration include every match. Multiply meanTicks by the variant's tickMs for simulated milliseconds. Only performance should vary across worker counts. It includes worker startup, module import, simulation, trace capture, shutdown and aggregation, and excludes the driver's replay and JSON output.

Each win rate includes a conservative pointwise 95% Hoeffding interval clipped to [0, 1]. The radius is `sqrt(log(40) / (2 * pairs))`. The two mirrored games form one observation. Coverage assumes independent seed pairs representative of play. A fixed seed sweep alone cannot establish that assumption or predict human behaviour. These intervals do not test differences across variants.

Each variant retains both first-seed traces in samples. Keep reports private because traces contain full state. The driver checks each sample before it prints JSON. To check a saved sample, use its assignment to reconstruct the same rules:

<!-- guide: replay -->
```ts
import { replayTrace } from "simwren/testing";
import { createMatch } from "./match.ts";

for (const { samples } of report.results) {
  for (const { assignment, trace } of samples) {
    const result = replayTrace(createMatch(assignment).game, trace, report.config.rulesRevision);
    if (!result.ok) throw new Error(`Divergence at tick ${result.tick}`);
  }
}
```
