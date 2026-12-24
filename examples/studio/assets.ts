export const addons = ["loaders/GLTFLoader", "utils/BufferGeometryUtils", "utils/SkeletonUtils"];
export const threeFiles = ["three.module.js", "three.core.js"];
export const playerFiles = [
  "profile",
  "timeline",
  "player",
  "panels",
  "player-ui",
  "controls",
  "viewport",
  "display",
  "appearance",
  "gltf",
  "pose",
];
export const browserFiles: Record<string, string> = {
  "/": "player.html",
  "/three-license": "three-LICENSE",
  "/src/client/connection.js": "src/client/connection.js",
  "/src/client/ui/controls.js": "src/client/ui/controls.js",
  "/src/client/ui/movement.js": "src/client/ui/movement.js",
  "/src/environment.js": "src/environment.js",
  "/src/gltf.js": "src/gltf.js",
  "/src/predict.js": "src/predict.js",
};
for (const name of playerFiles) browserFiles["/" + name + ".js"] = "examples/studio/" + name + ".js";
for (const name of [...threeFiles, ...addons.map(n => "addons/" + n + ".js")])
  browserFiles["/" + name] = name;
