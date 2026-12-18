import { readExport } from "./read.ts";
import { listenHost } from "../../src/server/listen.ts";
import { parseLevel } from "../../src/level3d.ts";
import { requireLocalHost } from "../../src/server.ts";
import { createHost } from "../../src/server/host.ts";
import { createGame } from "./game.ts";
import { browserFiles } from "./assets.ts";

const level = parseLevel(readExport("level.json"));
const files: Parameters<typeof createHost>[1] = {
  "/level.json": ["application/json", Buffer.from(JSON.stringify(level))],
};
for (const [route, path] of Object.entries(browserFiles)) {
  const mime = route.endsWith(".js") ? "text/javascript" : route === "/" ? "text/html" : "text/plain";
  files[route] = [mime, path];
}
const game = createGame(level);
const port = process.env.PORT ?? "3185";
if (!/^\d+$/.test(port) || Number(port) > 65535)
  throw new RangeError("Set PORT to an integer from 0 to 65535.");
const host = createHost(game, files);
requireLocalHost(host.server);
try {
  const bound = await listenHost(host, Number(port), "127.0.0.1");
  console.log("Game ready on port", bound.port);
} catch (cause) {
  throw new Error("Cannot bind port " + port + ". Set PORT to an available local port.", { cause });
}
