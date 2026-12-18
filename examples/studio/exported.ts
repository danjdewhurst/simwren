import { readExport } from "./read.ts";
import { parseLevel } from "../../src/level3d.ts";
import { parseProject, projectLevel } from "../../src/project3d.ts";
import type { createHost } from "../../src/server/host.ts";
import { createGame, projectGame } from "./game.ts";
import { browserFiles } from "./assets.ts";

const input = readExport("level.json");
if (
  input &&
  typeof input === "object" &&
  "version" in input &&
  ["projectVersion", "levels", "exits", "prefabs", "instances", "start"].some(key => key in input)
)
  throw new TypeError("Mixed Studio level and project fields");
const source =
  input && typeof input === "object" && "version" in input ? parseLevel(input) : parseProject(input);
const game = "levels" in source ? projectGame(source) : createGame(source);
const linked = !!game.initial().checkpoint;
const level = "levels" in source && !linked ? projectLevel(source) : source;
const files: Parameters<typeof createHost>[1] = {
  "/level.json": ["application/json", Buffer.from(JSON.stringify(level))],
};
for (const [route, path] of Object.entries(browserFiles)) {
  const mime = route.endsWith(".js") ? "text/javascript" : route === "/" ? "text/html" : "text/plain";
  files[route] = [mime, path];
}

export { game, files, linked };
