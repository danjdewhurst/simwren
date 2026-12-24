import { trailFiles } from "../trail-files.ts";
import { requireLocalHost } from "../../src/server.ts";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game, type State, type Move } from "./game.ts";

export function createValleyHost(capture?: Parameters<typeof createHost<State, Move>>[2]) {
  const files = trailFiles(
    "echo-valley",
    ["display", "sound"],
    ["world3d", "dynamics3d", "client/spatial3d", "client/audio", "predict"],
  );
  const host = createHost(game, files, capture);
  requireLocalHost(host.server);
  return host;
}
runHost(import.meta, createValleyHost, "Echo Valley", 3183);
