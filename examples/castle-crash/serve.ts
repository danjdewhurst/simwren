import { fileURLToPath } from "node:url";
import { requireLocalHost } from "../../src/server.ts";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { initial, game, type State, type Move, type Packet } from "./game.ts";

const three = import.meta.resolve("three");
export function createCastleHost(capture?: Parameters<typeof createHost<State, Move, Packet>>[2]) {
  let match = 0;
  const host = createHost<State, Move, Packet>(
    { ...game, initial: () => initial(++match) },
    {
      "/": ["text/html", "examples/castle-crash/index.html"],
      "/client.js": ["text/javascript", "dist/examples/castle-crash/client.js"],
      "/shared.js": ["text/javascript", "dist/examples/castle-crash/shared.js"],
      "/scene.js": ["text/javascript", "dist/examples/castle-crash/scene.js"],
      "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
      "/three.module.js": ["text/javascript", fileURLToPath(three)],
      "/three.core.js": ["text/javascript", fileURLToPath(new URL("./three.core.js", three))],
      "/three-license": ["text/plain", fileURLToPath(new URL("../LICENSE", three))],
    },
    capture,
  );
  requireLocalHost(host.server);
  return host;
}
runHost(import.meta, createCastleHost, "Castle Crash", 3830);
