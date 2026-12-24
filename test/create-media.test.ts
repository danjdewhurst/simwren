import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { addAssetExample } from "./asset-browser.ts";
import { addAudioExample } from "./audio-browser.ts";
import { commandHere } from "./cli-process.ts";
import { workspace } from "./starter-fixture.ts";

// The repository build excludes both client.ts files because they need the starter's game.ts.
test("the asset and audio examples type-check in strict mode on a generated starter and pass check", async t => {
  const cwd = join(workspace(t), "lamp-light");
  await commandHere(["create", cwd]);
  const read = (name: string) => readFileSync(join(cwd, name), "utf8");
  const map = () => read("index.html").match(/<script type="importmap">(.*?)<\/script>/)?.[1];

  // The create tests install a starter with npm. Links to the same packages are enough here.
  mkdirSync(join(cwd, "node_modules/@types"), { recursive: true });
  symlinkSync(resolve("."), join(cwd, "node_modules/simwren"), "junction");
  for (const name of ["typescript", "@types/node"])
    symlinkSync(resolve("node_modules", name), join(cwd, "node_modules", name), "junction");
  const config = JSON.parse(read("tsconfig.json"));
  assert.equal(config.compilerOptions.strict, true);
  // The build already checks the declarations of the dependencies.
  config.compilerOptions.skipLibCheck = true;
  writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify(config));
  function check() {
    const bin = join(cwd, "node_modules/simwren/dist/src/cli/bin.js");
    const options = { cwd, encoding: "utf8", timeout: 30000 } as const;
    assert.equal(JSON.parse(execFileSync(process.execPath, [bin, "check", "--json"], options)).ok, true);
  }

  // New starters map simwren/audio. The audio example keeps the starter's map, so a copy loses no entry.
  const starter = map();
  assert.equal(JSON.parse(starter ?? "{}").imports["simwren/audio"], "/simwren-audio.js");
  addAssetExample(cwd);
  check();
  assert.match(read("dist/client.js"), /from "simwren\/assets"/);

  addAudioExample(cwd);
  assert.equal(map(), starter);
  check();
  assert.match(read("dist/client.js"), /from "simwren\/audio"/);
});
