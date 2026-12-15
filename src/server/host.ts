import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Game, PrivateGame } from "../game.ts";
import { acceptsHost, attachRoom } from "../server.ts";

/** Read explicit public assets once. The caller owns listening and shutdown. */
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
    if (!acceptsHost(server, req.headers.host)) return res.writeHead(403).end();
    const asset = assets.get(req.url ?? "");
    if (!asset) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": asset.type }).end(asset.body);
  });
  const sockets = attachRoom(server, game, capture);
  return { server, sockets };
}
