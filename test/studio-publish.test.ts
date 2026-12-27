import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { archive } from "../examples/studio/archive.ts";
import { runtime } from "../examples/studio/runtime.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { bundle, unpack } from "../src/cli/bundle.ts";
import { stageStudio } from "../src/cli/studio.ts";
import { parseProject } from "../src/project3d.ts";
import { entry } from "../src/tar.ts";

test("publish stages a matching Studio game with assets and managed control", async t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-publish-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.tar");
  const project = parseProject(puzzle);
  const prefix = runtime();
  writeFileSync(path, Buffer.from(await archive(prefix, project).arrayBuffer()));
  const app = join(dir, "app");
  stageStudio(path, app);
  const first = bundle(app);
  const host = join(dir, "host");
  unpack(host, first.body);
  const level = JSON.parse(readFileSync(join(host, "level.json"), "utf8"));
  assert.equal(level.name, puzzle.name);
  assert.equal(level.assets[0].id, "crate");
  for (const name of [
    "player.html",
    "examples/studio/player.js",
    "dist/deploy/control.js",
    "dist/deploy/config.js",
    "dist/deploy/project.js",
  ])
    assert(readFileSync(join(host, name)).length);
  for (const name of ["Dockerfile", "start.mjs", "project.json"]) assert(!existsSync(join(host, name)));
  assert.equal(bundle(host).hash, first.hash);
  const start = project.levels[0];
  assert(start);
  project.levels.push({ ...start, id: "next" });
  start.exits = [{ x: 10, z: 8, condition: "touch", destination: "next", spawn: 0 }];
  writeFileSync(path, Buffer.from(await archive(prefix, project).arrayBuffer()));
  const next = join(dir, "next");
  stageStudio(path, next);
  assert.equal(JSON.parse(readFileSync(join(next, "level.json"), "utf8")).levels.length, 2);
  assert.notEqual(bundle(next).hash, first.hash);
});

test("publish rejects incompatible runtime, malformed level and extra archive entries before staging", async t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-invalid-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prefix = runtime();
  const valid = Buffer.from(await archive(prefix, parseProject(puzzle)).arrayBuffer());
  const wrong = Buffer.from(valid);
  wrong[512] = 0;
  const bad = (data: unknown) =>
    Buffer.concat([
      new Uint8Array(prefix),
      entry("level.json", Buffer.from(JSON.stringify(data))),
      Buffer.alloc(1024),
    ]);
  const path = join(dir, "game.tar"),
    app = join(dir, "app");
  for (const input of [
    wrong,
    valid.subarray(0, -1),
    Buffer.concat([valid, entry("extra", Buffer.alloc(0))]),
    bad({ ...puzzle, assets: [] }),
    bad({ ...puzzle, levels: [] }),
    bad({ ...puzzle, version: 2 }),
  ]) {
    writeFileSync(path, input);
    assert.throws(() => stageStudio(path, app));
    assert(!existsSync(app));
  }
});
