import { fileURLToPath } from "node:url";

/** Serve the invitation dialog at the URL the game already imports for connect(). */
export function roomClientFiles(path = "/simwren-client.js"): Record<string, [string, string]> {
  if (!/^\/(?:[\w-]+\/)*[\w.-]+\.js$/.test(path) || path.endsWith("/rooms.js")) {
    throw new Error("Use an absolute client script path distinct from rooms.js.");
  }
  const rooms = import.meta.resolve("simwren/rooms");
  const directory = path.slice(0, path.lastIndexOf("/") + 1);
  return {
    [path]: ["text/javascript", fileURLToPath(new URL("./lobby.js", rooms))],
    [directory + "rooms.js"]: ["text/javascript", fileURLToPath(rooms)],
    [directory + "simwren.svg"]: [
      "image/svg+xml",
      fileURLToPath(new URL("../../../docs/assets/simwren.svg", rooms)),
    ],
  };
}

/** The game modules that client.ts imports: each path relative to dist, with the bytes that the check read. */
export type ClientModules = ReadonlyMap<string, Uint8Array>;

/** Give each module the URL that the browser resolves from its path. Spread the result before the fixed routes. */
export function moduleRoutes(modules: ClientModules) {
  const routes: Record<string, [mime: string, body: Uint8Array]> = {};
  for (const [file, body] of modules)
    routes[new URL(`./${file}`, "http://localhost/").pathname] = ["text/javascript", body];
  return routes;
}
