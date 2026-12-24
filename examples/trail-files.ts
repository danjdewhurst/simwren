import { fileURLToPath } from "node:url";
export function trailFiles(name: string, extra: string[], sdk: string[]) {
  const three = import.meta.resolve("three");
  const files: Record<string, [string, string]> = {
    "/": ["text/html", "examples/" + name + "/index.html"],
    "/trail-controls.js": ["text/javascript", "dist/examples/trail-controls.js"],
    "/press-counter.js": ["text/javascript", "dist/examples/press-counter.js"],
    "/fox.glb": ["model/gltf-binary", "examples/wildwood/fox.glb"],
    "/three-license": ["text/plain", fileURLToPath(new URL("../LICENSE", three))],
  };
  for (const module of ["client", "scene", "game", ...extra])
    files["/" + module + ".js"] = ["text/javascript", "dist/examples/" + name + "/" + module + ".js"];
  for (const name of [
    ...sdk,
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
  return files;
}
