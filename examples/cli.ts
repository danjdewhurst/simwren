import { deployCommand, hostCommand } from "../deploy/cli.ts";
import { runCli } from "../src/cli/cli.ts";
import { matchCommands } from "../src/cli/commands.ts";
import { createCommand } from "../src/cli/create.ts";
import { roomsCommand } from "../src/cli/project.ts";
import { targetCommand } from "../src/cli/target.ts";
import { verifyCommand } from "../src/cli/verify.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { watchPlaytest } from "../src/testing/runner.ts";

const seedFormat = "1–64 ASCII letters, digits, underscores or hyphens";
// Keep even the revision modules lazy so inspection needs neither game directory.
const commands = matchCommands(
  {
    gameId: "seed-dash",
    async playtest() {
      const { runSeedDashMatch } = await import("./seed-dash/match.ts");
      return runSeedDashMatch();
    },
    async replay(trace) {
      const { rulesRevision } = await import("./seed-dash/revision.ts");
      const { game } = await import("./seed-dash/game.ts");
      return replayTrace(game, trace, rulesRevision);
    },
  },
  {
    gameId: "tide-call",
    seedHelp: `--seed accepts ${seedFormat} (default harbour). Use --seed=VALUE for a leading dash.`,
    async playtest(seed) {
      const { isSeed } = await import("./tide-call/game.ts");
      if (seed !== undefined && !isSeed(seed)) {
        return { ok: false, code: "usage", reason: "Invalid --seed.", nextStep: `Use ${seedFormat}.` };
      }
      const { runTideCallMatch } = await import("./tide-call/match.ts");
      return runTideCallMatch(seed);
    },
    async replay(trace) {
      const { rulesRevision } = await import("./tide-call/revision.ts");
      const { createTideCall, isSeed } = await import("./tide-call/game.ts");
      const state = trace.initialState;
      if (!state || typeof state !== "object" || !("seed" in state) || !isSeed(state.seed)) {
        return {
          ok: false,
          code: "trace",
          path: "$.initialState.seed",
          reason: "Invalid or absent Tide Call seed at $.initialState.seed.",
          nextStep: `Use a trace with a seed of ${seedFormat}.`,
        };
      }
      return replayTrace(createTideCall(state.seed), trace, rulesRevision);
    },
  },
  {
    gameId: "burrow",
    async playtest() {
      const { runBurrowMatch } = await import("./burrow/match.ts");
      return runBurrowMatch();
    },
    async replay(trace) {
      const { rulesRevision } = await import("./burrow/revision.ts");
      const { game } = await import("./burrow/game.ts");
      return replayTrace(game, trace, rulesRevision);
    },
  },
  {
    gameId: "lantern-yard",
    async playtest(_seed, onThrow) {
      return watchPlaytest(await import("./lantern-yard/match.ts"), onThrow);
    },
    async replay(trace) {
      const { game } = await import("./lantern-yard/game.ts");
      const { rulesRevision } = await import("./lantern-yard/match.ts");
      // Never deserialize solver bytes from a user-supplied initial state, even on a restored trace.
      return replayTrace(game, trace, rulesRevision, game.initial());
    },
  },
);

const rooms = roomsCommand({
  "seed-dash": async () => (await import("./seed-dash/serve.ts")).createSeedDashRooms(),
  "tide-call": async () => (await import("./tide-call/serve.ts")).createTideCallRooms(),
  thornwall: async () => (await import("./thornwall/serve.ts")).createThornwallRooms(),
  burrow: async () => (await import("./burrow/serve.ts")).createBurrowRooms(),
  burrowbound: async () => (await import("./burrowbound/serve.ts")).createBurrowboundRooms(),
  "castle-crash": async () => (await import("./castle-crash/serve.ts")).createCastleRooms(),
  "echo-valley": async () => (await import("./echo-valley/serve.ts")).createValleyRooms(),
  wildwood: async () => (await import("./wildwood/serve.ts")).createWildwoodRooms(),
  "lantern-yard": async () => (await import("./lantern-yard/serve.ts")).createYardRooms(),
  "paint-quay": async () => (await import("./paint-quay/serve.ts")).createPaintQuayRooms(),
  "foggy-pane": async () => (await import("./foggy-pane/serve.ts")).createFoggyPaneRooms(),
  "harbour-run": async () => (await import("./harbour/serve.ts")).createHarbourRooms(),
  "lantern-leap": async () => (await import("./lantern-leap/serve.ts")).createLeapRooms(),
});

await runCli(process.argv.slice(2), [
  createCommand,
  ...commands,
  rooms,
  targetCommand,
  deployCommand("examples"),
  hostCommand,
  verifyCommand,
]);
