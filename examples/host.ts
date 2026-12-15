import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { Game, PrivateGame } from "../src/game.ts";
import { attachRoom } from "../src/server.ts";

export function createHost<State, Input, View = State>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  files: Record<string, [mime: string, file: string]>,
  capture?: Parameters<typeof attachRoom<State, Input, View>>[2],
) {
  const assets = new Map<string, { type: string; body: Buffer }>();
  for (const [path, [mime, file]] of Object.entries(files)) {
    const type = mime.startsWith("text/") ? mime + "; charset=utf-8" : mime;
    assets.set(path, { type, body: readFileSync(file) });
  }
  const server = createServer((req, res) => {
    const asset = assets.get(req.url ?? "");
    if (!asset) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": asset.type }).end(asset.body);
  });
  const sockets = attachRoom(server, game, capture);
  return { server, sockets };
}

export function runHost(
  entry: ImportMeta,
  create: () => { server: Server },
  title: string,
  defaultPort: number,
) {
  // Early Node 24 releases lack import.meta.main.
  const main = process.argv[1];
  if (!(entry.main ?? (main && existsSync(main) && entry.filename === realpathSync(main)))) return;
  const { server } = create();
  server.listen(Number(process.env.PORT ?? defaultPort), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address === "object") console.log(title + " ready on port", address.port);
  });
}
