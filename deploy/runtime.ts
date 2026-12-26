import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { startControl } from "./control.ts";
import { probe, SaveStoreError } from "./probe.ts";
import { listenHost } from "../src/server/listen.ts";
import { assetManifest, type createRoomHost } from "../src/server/host.ts";
import { hostPersistence, type RoomEvent } from "../src/server/rooms.ts";
import { accessPolicy, listenAddress, type Settings, settings, startFailures } from "./config.ts";

type Host = ReturnType<typeof createRoomHost>;

export function hostOptions(config: Settings, report: (event: RoomEvent) => void) {
  return {
    maxRooms: config.maxRooms,
    allowRequest: accessPolicy(config.origin, process.env.SIMWREN_RELEASE),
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
  if (error instanceof SaveStoreError) return startFailures.saves;
  if (error instanceof ListenError) return startFailures.listen;
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return code === "EROFS" || code === "EACCES" ? startFailures.file : startFailures.other;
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
    const managed = process.env.SIMWREN_MANAGED === "1";
    const local = managed && process.env.SIMWREN_LOCAL_SAVES === "1";
    // The helper gives this container an exclusive volume. On Docker restart the
    // previous Node process is gone but its PID can be reused inside the namespace.
    if (local && existsSync("data/.lock") && readFileSync("data/.lock", "utf8") === process.pid + "\n")
      unlinkSync("data/.lock");
    const candidate = await create(config, () => {});
    if (managed) {
      const validate = hostPersistence.get(candidate.server);
      if (local) {
        if (typeof validate !== "function") throw new SaveStoreError();
        if (existsSync("/run/simwren/validate"))
          await validate().catch(() => {
            throw new SaveStoreError();
          });
      } else if (validate !== false) throw new SaveStoreError();
    }
    await probe(candidate, config);
    if (process.env.SIMWREN_PROBE_ONLY === "1") return;
    const host = await create(config, event => log({ ...event }));
    // Fail closed before the listener opens, including on Docker restart.
    if (managed) host.rooms.setDraining(readFileSync("/run/simwren/admission", "utf8") !== "open");
    if (managed && typeof hostPersistence.get(host.server) !== typeof hostPersistence.get(candidate.server))
      throw new SaveStoreError();
    const release = process.env.SIMWREN_RELEASE;
    if (release)
      host.server.prependListener("request", (_, res) => res.setHeader("X-Simwren-Release", release));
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
        assetManifest.get(host.server),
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
    // The game can throw here. Only the log of the operator shows its error.
    console.error(error);
    process.exitCode = 1;
  }
}
