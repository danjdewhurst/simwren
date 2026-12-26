import { roomClientFiles } from "../../src/server/client-files.ts";
import { createHost, createRoomHost } from "../../src/server/host.ts";
import type { RoomOptions } from "../../src/server/rooms.ts";
import { createLocalSaveStore, type SaveOptions } from "../../src/server/saves.ts";
import { type Field, goal, type Point } from "./game.ts";
import { runHost } from "../host.ts";
import { createCapture } from "./capture.ts";
import { game } from "./game.ts";

const capture = () => (process.env.SIMWREN_CAPTURE === "1" ? createCapture() : undefined);

/** A returning player keeps the score of the current round. A finished round starts again at zero. */
type Progress = { score: number };

export function seedDashSaves(path = ".simwren/saves"): SaveOptions<Field, Progress> {
  return {
    store: createLocalSaveStore(path),
    gameId: "seed-dash",
    progress: (state, slot) => ({ score: state.birds[slot]?.score ?? 0 }),
    // A round can end at the goal or above it, so accept those scores too.
    accepts: (value): value is Progress =>
      !!value &&
      typeof value === "object" &&
      Object.keys(value).join() === "score" &&
      Number.isSafeInteger((value as Progress).score) &&
      (value as Progress).score >= 0,
    restore: (state, slot, saved) => {
      // A restore never starts with a winner.
      const score = saved.score < goal ? saved.score : 0;
      return {
        ...state,
        birds: state.birds.map((bird, index) => (index === slot ? { ...bird, score } : bird)),
      };
    },
  };
}

/** The browser files of both Seed Dash hosts. The Docker allowlist must include each one. */
export const seedDashFiles: Parameters<typeof createHost>[1] = {
  "/": ["text/html", "examples/seed-dash/index.html"],
  "/client.js": ["text/javascript", "dist/examples/seed-dash/client.js"],
  "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
  "/src/client/ui.js": ["text/javascript", "dist/src/client/ui.js"],
  "/src/input.js": ["text/javascript", "dist/src/input.js"],
  "/src/predict.js": ["text/javascript", "dist/src/predict.js"],
  "/game.js": ["text/javascript", "dist/examples/seed-dash/game.js"],
  "/motion.js": ["text/javascript", "dist/examples/seed-dash/motion.js"],
};

export function createSeedDashHost() {
  // A congested client must disconnect before it can miss a roster reset.
  return createHost({ ...game, cadence: { every: 1, maxCatchUp: 1 } }, seedDashFiles, capture());
}

export function createSeedDashRooms(
  options: RoomOptions<Field, Point, Progress> = {},
  extra: typeof seedDashFiles = {},
) {
  return createRoomHost(
    game,
    { ...seedDashFiles, ...extra, ...roomClientFiles("/src/client/connection.js") },
    {
      capture: capture(),
      // Saves are off by default. SIMWREN_SAVES=1 keeps scores in .simwren/saves.
      saves: process.env.SIMWREN_SAVES === "1" ? seedDashSaves() : undefined,
      verifyScore: (before, after, slot) =>
        (after.birds[slot]?.score ?? 0) > (before.birds[slot]?.score ?? 0),
      ...options,
    },
  );
}

runHost(import.meta, createSeedDashHost, "Seed Dash", 3177);
