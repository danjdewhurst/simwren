import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runtimeFiles } from "../deploy/stage.ts";

test("deploy staging covers every public SDK module and its imports", async () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const files = await runtimeFiles(".");
  for (const entry of Object.values(manifest.exports as Record<string, { import: string }>)) {
    assert(files.includes(entry.import.slice(2)), entry.import);
  }
  for (const file of [
    "dist/src/physics.js",
    "dist/src/server/saves.js",
    "dist/src/client/lobby.js",
    "dist/deploy/project.js",
    "dist/deploy/control.js",
  ]) {
    assert(files.includes(file), file);
  }
  // The image copies these files from the installed package, so npm must ship each one.
  assert.deepEqual(
    files.filter(file => !manifest.files.includes(file)),
    [],
  );
  assert(!files.some(file => /\/cli\/|\/dev\.js$|\/stage\.js$/.test(file)));
});
