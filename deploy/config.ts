import type { IncomingMessage } from "node:http";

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

/** No forwarded headers. A TLS proxy preserves the public Host and browser Origin. */
export function accessPolicy(origin?: string) {
  const publicHost = origin && new URL(origin).host;
  return (request: IncomingMessage) => {
    const { host, origin: source } = request.headers;
    if (request.method !== "GET" && request.method !== "HEAD") return false;
    if (!host) return false;
    if (request.url === "/healthz" && /^127\.0\.0\.1(:\d{1,5})?$/.test(host)) return true;
    if (publicHost) {
      if (host !== publicHost) return false;
      if (request.url === "/play") return source === origin;
      return !source || source === origin;
    }
    return /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(host) && (!source || source === "http://" + host);
  };
}
