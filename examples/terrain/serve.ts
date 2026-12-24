import { createHost } from "../../src/server/host.ts";
import { requireLocalHost } from "../../src/server.ts";
import { runHost } from "../host.ts";
import { readExport } from "../studio/read.ts";
import { generate, parseLandscape } from "./landscape.ts";
import { walker } from "./game.ts";

export function terrainHost(input: unknown = generate(116)) {
  const map = parseLandscape(input);
  const game = walker(map);
  game.initial();
  const host = createHost(game, {
    "/": ["text/html", "examples/terrain/index.html"],
    "/map.json": ["application/json", Buffer.from(JSON.stringify(map))],
    "/client.js": ["text/javascript", "dist/examples/terrain/client.js"],
    "/game.js": ["text/javascript", "dist/examples/terrain/game.js"],
    "/landscape.js": ["text/javascript", "dist/examples/terrain/landscape.js"],
    "/src/level.js": ["text/javascript", "dist/src/level.js"],
    "/src/world3d.js": ["text/javascript", "dist/src/world3d.js"],
  });
  requireLocalHost(host.server);
  return host;
}
runHost(
  import.meta,
  () => terrainHost(process.argv[2] ? readExport(process.argv[2]) : undefined),
  "Terrain Studio",
  3196,
);
