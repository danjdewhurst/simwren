import { readFileSync } from "node:fs";
import { parseLevel } from "../../src/level3d.ts";
import { requireLocalHost } from "../../src/server.ts";
import { createHost } from "../../src/server/host.ts";
import { createGame } from "./game.ts";
import { browserFiles } from "./assets.ts";

const level = parseLevel(JSON.parse(readFileSync("level.json", "utf8")));
const files: Parameters<typeof createHost>[1] = {
  "/level.json": ["application/json", Buffer.from(JSON.stringify(level))],
};
for (const [route, path] of Object.entries(browserFiles)) {
  const mime = route.endsWith(".js") ? "text/javascript" : route === "/" ? "text/html" : "text/plain";
  files[route] = [mime, path];
}
const game = createGame(level);
const { server } = createHost(game, files);
requireLocalHost(server);
server.listen(Number(process.env.PORT ?? 3185), "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address === "object") console.log("Game ready on port", address.port);
});
