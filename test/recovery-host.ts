import type { Game } from "../src/game.ts";
import { createRoomHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";

export const game: Game<number, number> = {
  slots: 2,
  tickMs: 25,
  initial: () => 0,
  accepts: (x): x is number => x === 1,
  step: (value, frame) => value + (frame[0] ?? 0),
};

export function recovery(path: string) {
  return { path, gameId: "counter-v1", acceptsState: (x: unknown): x is number => Number.isSafeInteger(x) };
}

if (process.send && process.argv[1] === import.meta.filename && process.argv[2]) {
  const host = createRoomHost(game, {}, { recovery: recovery(process.argv[2]) });
  const { port } = await listenHost(host, 0, "127.0.0.1");
  process.send(port);
}
