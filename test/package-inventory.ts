import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { sep } from "node:path";

// Keep compatibility expectations independent of package.json and the release guide.
const modules: Record<string, string> = {
  ".": "game",
  "./client": "client/connection",
  "./server": "server/index",
  "./testing": "testing/index",
};
for (const name of [
  "voice",
  "rooms",
  "ui",
  "assets",
  "audio",
  "model3d",
  "camera3d",
  "follow3d",
  "spatial3d",
])
  modules["./" + name] = "client/" + name;
for (const name of [
  "level",
  "project",
  "construction",
  "physics",
  "random",
  "input",
  "predict",
  "character",
  "inventory",
  "environment",
  "world3d",
  "dynamics3d",
  "level3d",
  "project3d",
  "balance",
  "combat",
  "layout",
  "rpg",
  "matchmaking",
  "fair-play",
  "spectators",
  "vehicles",
  "host",
  "plugins",
])
  modules["./" + name] = name;

export function checkSdkInventory(entries: Record<string, unknown>, files: string[]) {
  const expected: Record<string, unknown> = { "./package.json": "./package.json" };
  for (const [key, name] of Object.entries(modules)) {
    const base = "./dist/src/" + name;
    expected[key] = { types: base + ".d.ts", import: base + ".js", default: base + ".js" };
  }
  assert.deepEqual(entries, expected);
  // Each source module ships its code and declarations. A module that is missing here breaks an installed game.
  const sdk = globSync("src/**/*.ts").flatMap(file => {
    const name = "dist/" + file.split(sep).join("/").slice(0, -".ts".length);
    // The browser UI bundles these modules into ui.js. Their declarations remain separate.
    return name.startsWith("dist/src/client/ui/") ? [name + ".d.ts"] : [name + ".js", name + ".d.ts"];
  });
  assert.deepEqual(files.filter(file => file.startsWith("dist/src/")).sort(), sdk.sort());
}
