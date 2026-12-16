import { startControl } from "./control.ts";
import { probe } from "./probe.ts";
import { listenHost } from "../src/server/listen.ts";
import type { createRoomHost } from "../src/server/host.ts";
import type { RoomEvent } from "../src/server/rooms.ts";
import { accessPolicy, type Settings, settings } from "./config.ts";

type Host = ReturnType<typeof createRoomHost>;

export function hostOptions(config: Settings, report: (event: RoomEvent) => void) {
  return {
    maxRooms: config.maxRooms,
    allowRequest: accessPolicy(config.origin),
    onEvent: report,
    capture: undefined,
  };
}

export const health: Parameters<typeof createRoomHost>[1] = {
  "/healthz": ["application/json", "deploy/health.json"],
};

export async function runImage(
  kind: "examples" | "project",
  create: (config: Settings, report: (event: RoomEvent) => void) => Host | Promise<Host>,
) {
  function log(event: Record<string, unknown>) {
    console.log(JSON.stringify(event));
  }
  try {
    const config = settings(
      process.env.SIMWREN_GAME,
      process.env.SIMWREN_MAX_ROOMS,
      process.env.SIMWREN_ORIGIN,
      kind,
    );
    await probe(await create(config, () => {}), config);
    const host = await create(config, event => log({ ...event }));
    host.server.maxConnections = host.rooms.capacity + 64;
    host.server.headersTimeout = 10_000;
    host.server.requestTimeout = 15_000;
    host.server.keepAliveTimeout = 5000;
    const closeControl = await startControl(
      host.rooms,
      draining => log({ type: "admission", draining }),
      undefined,
      config.origin,
    );
    host.server.once("close", closeControl);
    const { close } = await listenHost(host, 8080, "0.0.0.0");
    const stop = async () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      await close();
      log({ type: "stopped" });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    log({ type: "ready", game: config.game, maxRooms: config.maxRooms, port: 8080 });
  } catch {
    console.error("Cannot start the private host. Check the game, room limit, origin, assets and port.");
    process.exitCode = 1;
  }
}
