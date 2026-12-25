import { startControl } from "./control.ts";
import { probe, SaveStoreError } from "./probe.ts";
import { listenHost } from "../src/server/listen.ts";
import type { createRoomHost } from "../src/server/host.ts";
import type { RoomEvent } from "../src/server/rooms.ts";
import { accessPolicy, listenAddress, type Settings, settings } from "./config.ts";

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

class ListenError extends Error {
  constructor(cause: unknown) {
    super("The host cannot listen.", { cause });
  }
}

/** A host opens its assets and any SQLite store at creation, so a file error can come from either. */
function startFailure(error: unknown) {
  if (error instanceof SaveStoreError)
    return "The player save store cannot open. Keep the store in ./data. Give a container a volume with deploy --data NAME. Without a container, the user of the host must own ./data with mode 0700.";
  if (error instanceof ListenError)
    return "The host cannot listen. Set PORT to a free port and SIMWREN_HOST to an address of this machine.";
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (code === "EROFS" || code === "EACCES")
    return "The host cannot open or write a file. A container has a read-only file system. Check the game assets. If the game has player saves, keep them in ./data. Use deploy --data NAME for a container. Without a container, the user of the host must own ./data.";
  return "Cannot start the private host. Check the game, player saves, room limit, origin, assets and port.";
}

export async function runImage(
  kind: "examples" | "project",
  create: (config: Settings, report: (event: RoomEvent) => void) => Host | Promise<Host>,
) {
  function log(event: Record<string, unknown>) {
    console.log(JSON.stringify(event));
  }
  let config: Settings;
  let address: ReturnType<typeof listenAddress>;
  try {
    const { SIMWREN_GAME, SIMWREN_MAX_ROOMS, SIMWREN_ORIGIN, PORT, SIMWREN_HOST } = process.env;
    config = settings(SIMWREN_GAME, SIMWREN_MAX_ROOMS, SIMWREN_ORIGIN, kind);
    address = listenAddress(PORT, SIMWREN_HOST);
  } catch (error) {
    // These messages are fixed text without the value.
    console.error(error instanceof Error ? error.message : "Invalid host settings.");
    process.exitCode = 1;
    return;
  }
  try {
    await probe(await create(config, () => {}), config);
    const host = await create(config, event => log({ ...event }));
    host.server.maxConnections = host.rooms.capacity + 64;
    host.server.headersTimeout = 10_000;
    host.server.requestTimeout = 15_000;
    host.server.keepAliveTimeout = 5000;
    // The control socket is private only inside the network namespace of a container, so only the image asks for it.
    if (process.env.SIMWREN_CONTROL === "1") {
      const closeControl = await startControl(
        host,
        draining => log({ type: "admission", draining }),
        undefined,
        config.origin,
      );
      host.server.once("close", closeControl);
    }
    const { port, close } = await listenHost(host, address.port, address.host).catch(error => {
      throw new ListenError(error);
    });
    const stop = async () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      await close();
      log({ type: "stopped" });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    log({ type: "ready", game: config.game, maxRooms: config.maxRooms, host: address.host, port });
  } catch (error) {
    console.error(startFailure(error));
    process.exitCode = 1;
  }
}
