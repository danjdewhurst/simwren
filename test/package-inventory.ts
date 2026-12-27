import assert from "node:assert/strict";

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

const internal = [
  "balance-worker",
  "client/lobby",
  "dev",
  "gltf",
  "level3d-core",
  "limits",
  "room",
  "rules3d",
  "server",
  "trace-file",
  "trig",
  "tar",
  ...[
    "bin",
    "bundle",
    "diagnostics",
    "gate",
    "host-helper",
    "cli",
    "commands",
    "create",
    "network",
    "project",
    "releases",
    "screenshot",
    "screenshot-host",
    "setup",
    "target",
    "studio",
    "verify",
  ].map(name => "cli/" + name),
  ...[
    "build",
    "debugger",
    "imports",
    "keep-match",
    "lag",
    "model",
    "overlay",
    "recording",
    "reload",
    "seat-memory",
    "seats",
    "server",
    "watch",
  ].map(name => "devtools/" + name),
  ...[
    "assets",
    "chat",
    "client-files",
    "host",
    "listen",
    "match",
    "persistent",
    "pg-rooms",
    "room-db",
    "sqlite-rooms",
    "postgres",
    "profiles",
    "recovery",
    "rooms",
    "saves",
    "sqlite",
    "world",
  ].map(name => "server/" + name),
  ...["clock", "explore", "fuzz", "regression", "replay", "runner", "sweep", "timeline", "trace"].map(
    name => "testing/" + name,
  ),
];

export function checkSdkInventory(entries: Record<string, unknown>, files: string[]) {
  const expected: Record<string, unknown> = { "./package.json": "./package.json" };
  for (const [key, name] of Object.entries(modules)) {
    const base = "./dist/src/" + name;
    expected[key] = { types: base + ".d.ts", import: base + ".js", default: base + ".js" };
  }
  assert.deepEqual(entries, expected);
  const sdk = [...Object.values(modules), ...internal].flatMap(name => [
    "dist/src/" + name + ".js",
    "dist/src/" + name + ".d.ts",
  ]);
  // The browser UI bundles these modules into ui.js. Their declarations remain separate.
  for (const name of [
    "canvas",
    "controls",
    "isometric",
    "look",
    "movement",
    "playback",
    "replay",
    "preferences",
    "scoreboard",
    "size",
    "tiles",
  ])
    sdk.push("dist/src/client/ui/" + name + ".d.ts");
  assert.deepEqual(files.filter(file => file.startsWith("dist/src/")).sort(), sdk.sort());
}
