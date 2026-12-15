import { randomBytes } from "node:crypto";
import { createHost, runHost } from "../host.ts";
import { createTideCall, defaultSeed } from "./game.ts";

export function createTideCallHost() {
  // Only initial depends on the seed. The room calls it again on every join and departure.
  const game = {
    ...createTideCall(defaultSeed),
    initial: () => createTideCall(randomBytes(32).toString("hex")).initial(),
  };
  return createHost(game, {});
}

runHost(import.meta, createTideCallHost, "Tide Call", 3178);
