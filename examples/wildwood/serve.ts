import { fileURLToPath } from "node:url";
import { requireLocalHost } from "../../src/server.ts";
import { createHost } from "../../src/server/host.ts";
import { runHost } from "../host.ts";
import { game, type State, type Move } from "./game.ts";

export function createWildwoodHost(capture?: Parameters<typeof createHost<State, Move>>[2]) {
  const three = import.meta.resolve("three");
  const files: Record<string, [string, string]> = {
    "/": ["text/html", "examples/wildwood/index.html"],
    "/fox.glb": ["model/gltf-binary", "examples/wildwood/fox.glb"],
    "/three-license": ["text/plain", fileURLToPath(new URL("../LICENSE", three))],
  };
  for (const name of ["client", "scene", "game", "prediction"])
    files["/" + name + ".js"] = ["text/javascript", "dist/examples/wildwood/" + name + ".js"];
  for (const name of [
    "predict",
    "character",
    "client/connection",
    "client/ui",
    "client/follow3d",
    "client/model3d",
  ])
    files["/src/" + name + ".js"] = ["text/javascript", "dist/src/" + name + ".js"];
  for (const name of ["three.module.js", "three.core.js"])
    files["/" + name] = ["text/javascript", fileURLToPath(new URL(name, three))];
  for (const name of ["loaders/GLTFLoader", "utils/BufferGeometryUtils", "utils/SkeletonUtils"])
    files["/addons/" + name + ".js"] = [
      "text/javascript",
      fileURLToPath(new URL("../examples/jsm/" + name + ".js", three)),
    ];
  const host = createHost(game, files, capture);
  requireLocalHost(host.server);
  return host;
}
runHost(import.meta, createWildwoodHost, "Wildwood", 3182);
