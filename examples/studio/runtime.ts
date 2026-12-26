import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { entry } from "./archive.ts";
import { addons, threeFiles, playerFiles } from "./assets.ts";

export function runtime() {
  const files: Uint8Array[] = [];
  const paths = ["package.json", "level.json"];
  function add(path: string, source = path) {
    try {
      paths.push(path);
      files.push(entry(path, readFileSync(source)));
    } catch (cause) {
      throw new Error("Missing runtime file " + path + ". Run npm ci and npm run build.", { cause });
    }
  }
  const three = import.meta.resolve("three");
  for (const file of threeFiles) add(file, fileURLToPath(new URL(file, three)));
  add("three-LICENSE", fileURLToPath(new URL("../LICENSE", three)));
  for (const name of addons)
    add("addons/" + name + ".js", fileURLToPath(import.meta.resolve("three/addons/" + name + ".js")));
  const ws = new URL(".", import.meta.resolve("ws"));
  for (const file of [
    "LICENSE",
    "package.json",
    "wrapper.mjs",
    "index.js",
    ...[
      "buffer-util",
      "constants",
      "event-target",
      "extension",
      "limiter",
      "permessage-deflate",
      "receiver",
      "sender",
      "stream",
      "subprotocol",
      "validation",
      "websocket-server",
      "websocket",
    ].map(n => "lib/" + n + ".js"),
  ])
    add("node_modules/ws/" + file, fileURLToPath(new URL(file, ws)));
  for (const name of [
    "deploy/config",
    "deploy/control",
    "deploy/runtime",
    "deploy/probe",
    "src/client/lobby",
    "src/client/rooms",
    "src/game",
    "src/limits",
    "src/server",
    "src/server/host",
    "src/server/listen",
    "src/server/match",
    "src/server/chat",
    "src/server/profiles",
    "src/server/recovery",
    "src/server/rooms",
    "src/server/saves",
    "src/server/sqlite",
    "src/testing/trace",
    "src/client/connection",
    "src/client/ui/controls",
    "src/client/ui/movement",
    "src/project3d",
    "src/level",
    "src/level3d",
    "src/level3d-core",
    "src/rules3d",
    "src/environment",
    "src/world3d",
    "src/trig",
    "src/gltf",
    "src/predict",
    ...[
      "assets",
      "read",
      "standalone",
      "exported",
      "private",
      "game",
      "simulation",
      "navigation",
      "player-game",
      "behaviour",
      ...playerFiles,
    ].map(n => "examples/studio/" + n),
  ])
    add(name + ".js", "dist/" + name + ".js");
  add("deploy/health.json");
  add("simwren.svg", "docs/assets/simwren.svg");
  add("Dockerfile", "examples/studio/Dockerfile");
  add("LICENSE");
  add("player.html", "examples/studio/player.html");
  add("README.md", "examples/studio/PLAY.md");
  add("start.mjs", "examples/studio/start.mjs");
  files.push(entry(".dockerignore", Buffer.from("**\n" + paths.map(path => "!" + path).join("\n") + "\n")));
  files.push(
    entry(
      "package.json",
      Buffer.from(
        JSON.stringify({
          private: true,
          type: "module",
          engines: { node: ">=24" },
          scripts: { start: "node start.mjs" },
        }),
      ),
    ),
  );
  return Uint8Array.from(Buffer.concat(files)).buffer;
}
