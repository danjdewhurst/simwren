import { archive } from "../examples/studio/archive.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportStandalone, openWorkspace } from "../examples/studio/workspace.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { compileLevel } from "../src/level3d.ts";
import { parseProject, projectLevel, readProject, type Project } from "../src/project3d.ts";
import { gltfFixture } from "./gltf-fixture.ts";

const { assets, version, ...fields } = sample;
const first = { ...fields, id: "first" };
const second = { ...fields, id: "second", name: "Hill" };
const input: Project = { projectVersion: 1, start: second.id, assets, levels: [first, second] };

test("a legacy level keeps its simulation and migrates to one stable ID", () => {
  const project = readProject(JSON.stringify(sample));
  assert.equal(project.start, "level-1");
  assert.deepEqual(project.levels, [{ id: project.start, ...fields }]);
  const copy = projectLevel(project);
  assert.deepEqual(copy, sample);
  assert.deepEqual(compileLevel(copy), compileLevel(sample));
});

test("two independent levels share one glTF through export and reopen", () => {
  const gltf = gltfFixture(true).toString("base64");
  const model = { id: "demo", width: 1, depth: 1, height: 1, color: "#ffffff", vertices: [], gltf };
  const source = {
    ...input,
    assets: [model],
    levels: input.levels.map(level => ({
      ...level,
      objects: [{ x: 10, z: 8, asset: model.id }],
    })),
  };
  const project = parseProject(source);
  const text = JSON.stringify(project);
  assert.equal(text.split(gltf).length, 2);
  assert.deepEqual(readProject(text), source);
  assert.notEqual(project.assets[0], model);
  assert.notEqual(project.levels[0]?.heights[0], project.levels[1]?.heights[0]);
  const copy = projectLevel(project);
  assert.equal(copy.name, second.name);
  assert.equal(copy.version, version);
  assert.equal(projectLevel(project, first.id).name, first.name);
  assert.throws(() => projectLevel(project, "missing"), /level ID/);
  copy.heights[0]?.fill(3);
  copy.assets[0]?.vertices.push(1);
  copy.objects.pop();
  assert.deepEqual(project, source);
});

test("all levels must have distinct IDs and valid markers and references", () => {
  const levels = Array.from({ length: 16 }, (_, i) => ({ ...first, id: String(i) }));
  assert.equal(parseProject({ ...input, levels, start: "0" }).levels.length, 16);
  for (const patch of [
    { start: "missing" },
    { levels: [] },
    { levels: [...levels, second] },
    { levels: [second, second] },
    { assets: [...assets, assets[0]] },
    { levels: [second, { ...first, gems: [] }] },
    ...["", "bad id", "é", "a".repeat(33), 1].map(id => ({ levels: [second, { ...first, id }] })),
  ])
    assert.throws(() => parseProject({ ...input, ...patch }));
  const bad = { ...first, objects: [{ asset: "missing", x: 3, z: 1 }] };
  assert.throws(() => parseProject({ ...input, levels: [second, bad] }), /levels\[1\].*Unknown asset/);
});

test("project and standalone formats and versions cannot mix", () => {
  for (const data of [
    { ...sample, version: 2 },
    { ...sample, start: "first" },
    { ...sample, levels: [] },
    { ...sample, projectVersion: 1 },
    { ...input, version },
    { ...input, projectVersion: 2 },
    { ...input, objects: [] },
    { ...input, instances: [] },
    { ...input, levels: [first, { ...second, prefabs: [] }] },
    { ...input, levels: [first, { ...second, assets }] },
    { ...input, levels: [first, { ...second, version }] },
  ])
    assert.throws(() => parseProject(data), TypeError);
});

test("the 4 MiB limit applies to UTF-8 bytes before JSON parsing and after migration", () => {
  const limit = 4 * 1024 * 1024;
  const text = JSON.stringify({ ...input, note: "é" });
  const exact = text + " ".repeat(limit - Buffer.byteLength(text));
  assert.deepEqual(readProject(exact), input);
  assert.throws(() => readProject(`${exact}!`), /4 MiB/);
  const models = ["a", "b"].map(id => ({
    id,
    width: 1,
    depth: 1,
    height: 1,
    color: "#ffffff",
    vertices: [],
    gltf: "",
  }));
  const level = { ...sample, assets: models, objects: [] };
  const bytes = Math.floor((limit - Buffer.byteLength(JSON.stringify(level))) / 8) * 3;
  for (const model of models)
    model.gltf = Buffer.from(gltfFixture(false).toString().padEnd(bytes)).toString("base64");
  const legacy = JSON.stringify(level);
  assert.ok(Buffer.byteLength(legacy) <= limit);
  assert.throws(() => readProject(legacy), /Project exceeds 4 MiB/);
});

test("standalone export checks the size of the project a reader will reconstruct", async t => {
  const assets = ["one", "two"].map(id => ({
    id,
    width: 1,
    height: 1,
    depth: 1,
    color: "#ffffff",
    vertices: [],
    gltf: "",
  }));
  const project = {
    projectVersion: 1,
    start: "a",
    assets,
    levels: [{ ...fields, id: "a", objects: assets.map((a, i) => ({ asset: a.id, x: 3 + i * 2, z: 3 })) }],
  };
  const n = 3 * Math.floor((4194304 - Buffer.byteLength(JSON.stringify(project))) / 8);
  for (const model of assets)
    model.gltf = Buffer.from(gltfFixture(false).toString().padEnd(n)).toString("base64");
  const workspace = openWorkspace(parseProject(project));
  assert.throws(() => exportStandalone(workspace), /Save project/);
  const dir = mkdtempSync(join(tmpdir(), "short-level-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "game.tar");
  writeFileSync(file, new Uint8Array(await archive(new ArrayBuffer(0), workspace.project).arrayBuffer()));
  execFileSync("tar", ["-xf", file, "-C", dir]);
  // The exported host reads level.json from its working directory when it loads.
  const root = process.cwd();
  t.after(() => process.chdir(root));
  process.chdir(dir);
  const { game } = await import("../examples/studio/exported.ts");
  assert.equal(game().initial().world.objects.length, 2);
  writeFileSync("level.json", JSON.stringify({ ...sample, exits: [] }));
  const again = new URL("../examples/studio/exported.ts?mixed", import.meta.url).href;
  await assert.rejects(import(again), /Mixed Studio/);
  assert.deepEqual(exportStandalone(openWorkspace(parseProject(sample))), sample);
});
