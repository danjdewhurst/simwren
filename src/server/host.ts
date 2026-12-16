import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Game, PrivateGame } from "../game.ts";
import { acceptsHost, attachRoom } from "../server.ts";
import { allowed, attachRooms, type RoomOptions } from "./rooms.ts";

/** Each URL maps to a MIME type and a file path or generated content. */
type Assets = Record<string, [mime: string, file: string | Uint8Array]>;

function serveAssets(files: Assets, policy?: RoomOptions<unknown, unknown>["allowRequest"]) {
  const assets = new Map<string, { type: string; body: Buffer }>();
  for (const [path, [mime, file]] of Object.entries(files)) {
    const type = mime.startsWith("text/") ? mime + "; charset=utf-8" : mime;
    assets.set(path, { type, body: typeof file === "string" ? readFileSync(file) : Buffer.from(file) });
  }
  const server = createServer((req, res) => {
    if (!acceptsHost(server, req.headers.host) || !allowed(req, policy)) return res.writeHead(403).end();
    const asset = assets.get(req.url ?? "");
    if (!asset) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": asset.type }).end(asset.body);
  });
  return server;
}

/** Read explicit public assets once. The caller owns listening and shutdown. */
export function createHost<State, Input, View = State>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  files: Assets,
  capture?: Parameters<typeof attachRoom<State, Input, View>>[2],
) {
  const server = serveAssets(files);
  const sockets = attachRoom(server, game, capture);
  return { server, sockets };
}

/** Host independent invite-only matches on one listener. */
export function createRoomHost<State, Input, View = State>(
  game: Game<State, Input> | PrivateGame<State, Input, View>,
  files: Assets,
  options?: RoomOptions<State, Input>,
) {
  const server = serveAssets(files, options?.allowRequest);
  return { server, ...attachRooms(server, game, options) };
}
