import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";

export interface Settings {
  game: "seed-dash" | "tide-call" | "project";
  maxRooms: number;
  origin?: string;
}

/** Parse the same options at the CLI boundary and again inside the image. */
export function settings(
  value?: string,
  maxRooms = "16",
  origin?: string,
  kind: "examples" | "project" = "examples",
): Settings {
  const game = value ?? (kind === "project" ? "project" : "seed-dash");
  if (game !== "seed-dash" && game !== "tide-call" && game !== "project")
    throw new Error("Choose seed-dash or tide-call.");
  if ((kind === "project") !== (game === "project")) throw new Error("Use the matching game image.");
  if (!/^[1-9]\d?$/.test(maxRooms) || Number(maxRooms) > 64) {
    throw new Error("Choose a room limit from 1 to 64.");
  }
  if (origin !== undefined) {
    const parsed = URL.parse(origin);
    if (parsed?.protocol !== "https:" || parsed.origin !== origin) {
      throw new Error("Use an HTTPS origin without a path, credentials, query or fragment.");
    }
  }
  return { game, maxRooms: Number(maxRooms), origin };
}

/** Why a host cannot start. The deploy command looks for these fixed texts in the log of a failed container. */
export const startFailures = {
  saves:
    "The player save store cannot open. Keep the store in ./data. Give a container a volume with deploy --data NAME. Without a container, the user of the host must own ./data with mode 0700.",
  listen: "The host cannot listen. Set PORT to a free port and SIMWREN_HOST to an address of this machine.",
  file: "The host cannot open or write a file. A container has a read-only file system. Check the game assets. If the game has player saves, keep them in ./data. Use deploy --data NAME for a container. Without a container, the user of the host must own ./data.",
  other: "Cannot start the private host. Check the game, player saves, room limit, origin, assets and port.",
};

/** Read the listener address. The image sets SIMWREN_HOST to all interfaces, because its port mapping needs them. */
export function listenAddress(port = "8080", host = "127.0.0.1") {
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535)
    throw new Error("Invalid PORT. Choose a port from 0 to 65535.");
  if (!isIP(host)) throw new Error("Invalid SIMWREN_HOST. Use an IP address of this machine.");
  return { port: Number(port), host };
}

/** No forwarded headers. A TLS proxy preserves the public Host and browser Origin. */
export function accessPolicy(origin?: string, release?: string) {
  const publicHost = origin && new URL(origin).host;
  return (request: IncomingMessage) => {
    const expected = request.headers["x-simwren-release"];
    if (expected !== undefined && expected !== release) return false;
    const { host, origin: source } = request.headers;
    if (request.method !== "GET" && request.method !== "HEAD") return false;
    // A platform probe can use any Host. The answer is constant and reveals no state.
    if (request.url === "/healthz") return true;
    if (!host) return false;
    if (publicHost) {
      if (host !== publicHost) return false;
      if (request.url === "/play") return source === origin;
      return !source || source === origin;
    }
    return /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host) && (!source || source === "http://" + host);
  };
}

/** What an operator can ask of the private control socket. It is here so the CLI need not load that server. */
export type Action = "status" | "drain" | "open";
export function isAction(value: unknown): value is Action {
  return value === "status" || value === "drain" || value === "open";
}
