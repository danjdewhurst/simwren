import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { attachRoom } from "../../src/server.ts";
import { createCapture } from "./capture.ts";
import { game } from "./game.ts";

const files = [
  ["/", ["text/html", "examples/seed-dash/index.html"]],
  ["/client.js", ["text/javascript", "dist/examples/seed-dash/client.js"]],
  ["/game.js", ["text/javascript", "dist/examples/seed-dash/game.js"]],
] as const;
const assets = new Map<string, { mime: string; body: Buffer }>();
for (const [path, [mime, file]] of files) {
  assets.set(path, { mime, body: readFileSync(file) });
}
const server = createServer((req, res) => {
  const asset = assets.get(req.url ?? "");
  if (!asset) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": asset.mime + "; charset=utf-8" }).end(asset.body);
});
attachRoom(server, game, process.env.SIMWREN_CAPTURE === "1" ? createCapture() : undefined);
const port = Number(process.env.PORT ?? 3177);
server.listen(port, "127.0.0.1", () => console.log("Seed Dash ready on port", port));
