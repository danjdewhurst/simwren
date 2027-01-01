import { fileURLToPath } from "node:url";

const three = import.meta.resolve("three");

/** The page, the modules, the SDK files and Three.js for a 3D example. */
export function pageFiles(name: string, modules: string[], sdk: string[]) {
  const files: Record<string, [string, string]> = {
    "/": ["text/html", "examples/" + name + "/index.html"],
    "/three-license": ["text/plain", fileURLToPath(new URL("../LICENSE", three))],
  };
  for (const module of modules)
    files["/" + module + ".js"] = ["text/javascript", "dist/examples/" + name + "/" + module + ".js"];
  for (const module of sdk)
    files["/src/" + module + ".js"] = ["text/javascript", "dist/src/" + module + ".js"];
  for (const module of ["three.module.js", "three.core.js"])
    files["/" + module] = ["text/javascript", "dist/three/" + module];
  return files;
}

/** The page files with the controls and the follow camera. */
export function sceneFiles(name: string, modules: string[], sdk: string[]) {
  return pageFiles(name, modules, [...sdk, "client/connection", "client/ui", "client/follow3d"]);
}

/** The files of an example with the fox and its controls. */
export function trailFiles(name: string, extra: string[], sdk: string[]) {
  const files = sceneFiles(
    name,
    ["client", "scene", "game", ...extra],
    [...sdk, "character", "client/model3d"],
  );
  files["/trail-controls.js"] = ["text/javascript", "dist/examples/trail-controls.js"];
  files["/press-counter.js"] = ["text/javascript", "dist/examples/press-counter.js"];
  files["/fox.glb"] = ["model/gltf-binary", "examples/wildwood/fox.glb"];
  for (const module of ["loaders/GLTFLoader", "utils/BufferGeometryUtils", "utils/SkeletonUtils"])
    files["/addons/" + module + ".js"] = ["text/javascript", "dist/three/addons/" + module + ".js"];
  return files;
}
