import { readExport } from "./read.ts";
import { parseLevel } from "../../src/level3d.ts";
import { parseProject, projectLevel, type Project } from "../../src/project3d.ts";
import type { createHost } from "../../src/server/host.ts";
import { hostedPlayerGame } from "./player-game.ts";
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
const linked = "levels" in source && !!source.levels.find(l => l.id === source.start)?.exits?.length;
const level = "levels" in source && !linked ? projectLevel(source) : source;
// A validated standalone level can fit the file limit without the editor project envelope.
function playable(): Project {
  if ("levels" in level) return level;
  const { assets, version: _, ...scene } = level;
  return { projectVersion: 1, start: "level-1", assets, levels: [{ ...scene, id: "level-1" }] };
}
const game = (profile = false) => hostedPlayerGame(playable(), profile);
const files: Parameters<typeof createHost>[1] = {
  "/level.json": ["application/json", Buffer.from(JSON.stringify(level))],
};
for (const [route, path] of Object.entries(browserFiles)) {
  const mime = route.endsWith(".js") ? "text/javascript" : route === "/" ? "text/html" : "text/plain";
  files[route] = [mime, path];
}

export { files, game, linked };
