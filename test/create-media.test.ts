import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { buildStarter, workspace } from "./starter-fixture.ts";
import { addAssetExample } from "./asset-browser.ts";
import { addAudioExample } from "./audio-browser.ts";
import { command } from "./cli-process.ts";

test("the asset example type-checks in strict mode on a generated starter and passes check", t => {
  // The repository build excludes examples/assets/client.ts because it needs the starter's game.ts.
  const cwd = join(workspace(t), "lamp-light");
  command(["create", cwd]);
  addAssetExample(cwd);
  const options = buildStarter(cwd);
  const client = readFileSync(join(cwd, "dist/client.js"), "utf8");
  assert.match(client, /from "simwren\/assets"/);
  const check = JSON.parse(
    execFileSync(join(cwd, "node_modules/.bin/simwren"), ["check", "--json"], options),
  );
  assert.equal(check.ok, true);
});

test("the audio example type-checks in strict mode on a generated starter and passes check", t => {
  // The repository build excludes examples/audio/client.ts because it needs the starter's game.ts.
  const cwd = join(workspace(t), "loud-light");
  command(["create", cwd]);
  // New starters map simwren/audio. The example keeps the starter's map, so a copy loses no entry.
  const map = (html: string) => html.match(/<script type="importmap">(.*?)<\/script>/)?.[1];
  const starter = map(readFileSync(join(cwd, "index.html"), "utf8"));
  assert.equal(JSON.parse(starter ?? "{}").imports["simwren/audio"], "/simwren-audio.js");
  addAudioExample(cwd);
  assert.equal(map(readFileSync(join(cwd, "index.html"), "utf8")), starter);
  const options = buildStarter(cwd);
  const client = readFileSync(join(cwd, "dist/client.js"), "utf8");
  assert.match(client, /from "simwren\/audio"/);
  const check = JSON.parse(
    execFileSync(join(cwd, "node_modules/.bin/simwren"), ["check", "--json"], options),
  );
  assert.equal(check.ok, true);
});
