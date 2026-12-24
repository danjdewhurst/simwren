import { trailFiles } from "../trail-files.ts";
import { requireLocalHost } from "../../src/server.ts";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game, type State, type Move } from "./game.ts";

export function createWildwoodHost(capture?: Parameters<typeof createHost<State, Move>>[2]) {
  const files = trailFiles("wildwood", ["prediction"], ["input", "predict", "client/camera3d"]);
  const host = createHost(game, files, capture);
  requireLocalHost(host.server);
  return host;
}
runHost(import.meta, createWildwoodHost, "Wildwood", 3182);
