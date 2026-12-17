import { fileURLToPath } from "node:url";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game, type State, type Move, type View } from "./game.ts";

const three = import.meta.resolve("three");
export function createYardHost(capture?: Parameters<typeof createHost<State, Move, View>>[2]) {
  return createHost(
    game,
    {
      "/": ["text/html", "examples/lantern-yard/index.html"],
      "/client.js": ["text/javascript", "dist/examples/lantern-yard/client.js"],
      "/scene.js": ["text/javascript", "dist/examples/lantern-yard/scene.js"],
      "/src/client/connection.js": ["text/javascript", "dist/src/client/connection.js"],
      "/three.module.js": ["text/javascript", fileURLToPath(three)],
      "/three.core.js": ["text/javascript", fileURLToPath(new URL("./three.core.js", three))],
      "/three-license": ["text/plain", fileURLToPath(new URL("../LICENSE", three))],
    },
    capture,
  );
}
runHost(import.meta, createYardHost, "Lantern Yard", 3181);
