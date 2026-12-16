import { createSeedDashRooms } from "../examples/seed-dash/serve.ts";
import { createTideCallRooms } from "../examples/tide-call/serve.ts";
import type { RoomEvent } from "../src/server/rooms.ts";
import type { Settings } from "./config.ts";
import { health, hostOptions, runImage } from "./runtime.ts";

export function createAlphaHost(config: Settings, report: (event: RoomEvent) => void) {
  const create = config.game === "seed-dash" ? createSeedDashRooms : createTideCallRooms;
  return create(hostOptions(config, report), health);
}

if (import.meta.main) await runImage("examples", createAlphaHost);
