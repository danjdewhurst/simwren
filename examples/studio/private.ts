import { health, hostOptions, runImage } from "../../deploy/runtime.ts";
import { createRoomHost } from "../../src/server/host.ts";

await runImage("project", async (config, report) => {
  const { files, game } = await import("./exported.ts");
  return createRoomHost(
    game(),
    {
      ...files,
      ...health,
      "/client.js": ["text/javascript", "examples/studio/player.js"],
      "/src/client/connection.js": ["text/javascript", "src/client/lobby.js"],
      "/src/client/rooms.js": ["text/javascript", "src/client/rooms.js"],
      "/src/client/simwren.svg": ["image/svg+xml", "simwren.svg"],
    },
    {
      ...hostOptions(config, report),
      verifyScore: ({ world: before }, { world: after }) =>
        after.completedOnExit === true ||
        (!before.won && after.won) ||
        (!before.checkpoint?.unlocked && after.checkpoint?.unlocked === true),
    },
  );
});
