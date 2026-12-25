import { startControl } from "./control.ts";
import { probe, SaveStoreError } from "./probe.ts";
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

/** A host opens its assets and any SQLite store at creation, so a file error can come from either. */
function startFailure(error: unknown) {
  if (error instanceof SaveStoreError)
    return "The player save store cannot open. The container has a read-only file system, so a store in a local file cannot work. Remove saves from the deployed game.";
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (code === "EROFS" || code === "EACCES")
    return "The host cannot open or write a file. The container file system is read-only. Check the game assets, and remove player saves if the game has them.";
  return "Cannot start the private host. Check the game, player saves, room limit, origin, assets and port.";
}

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
      host,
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
  } catch (error) {
    console.error(startFailure(error));
    process.exitCode = 1;
  }
}
