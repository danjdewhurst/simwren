import { runCli } from "../src/cli/cli.ts";
import { matchCommands } from "../src/cli/commands.ts";
import { replayTrace } from "../src/testing/replay.ts";

const commands = matchCommands({
  async playtest() {
    const { runSeedDashMatch } = await import("./seed-dash/match.ts");
    return runSeedDashMatch();
  },
  async replay(trace) {
    const { gameId, rulesRevision } = await import("./seed-dash/revision.ts");
    if (trace.gameId !== gameId) return;
    const { game } = await import("./seed-dash/game.ts");
    return replayTrace(game, trace, rulesRevision);
  },
});

await runCli(process.argv.slice(2), commands);
