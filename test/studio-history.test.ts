import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { history, identify, serialize, merge } from "../examples/studio/history.ts";
import { report } from "../examples/studio/revision-report.ts";
import { sample } from "../examples/studio/sample.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { projectGame } from "../examples/studio/game.ts";
import { editPrefab } from "../examples/studio/prefabs.ts";
import { transform } from "../examples/studio/transform.ts";
import { editProject, openWorkspace } from "../examples/studio/workspace.ts";
import { projectLevel, readProject, type Project } from "../src/project3d.ts";
import { simulate } from "../src/game.ts";

test("history IDs survive moves, rotation and prefab creation but are not cloned", () => {
  const base = identify(sample);
  assert.equal(serialize(base), serialize(readProject(serialize(base))));
  const level = projectLevel(base);
  const first = level.objects[0];
  assert(first?.objectId);
  const id = first.objectId;
  transform(level, first, { x: 1, z: 3 }, "move");
  transform(level, first, first, "rotate");
  assert.equal(identify(level).levels[0]?.objects[0]?.objectId, id);
  transform(level, first, { x: 2, z: 3 }, "duplicate");
  const copy = identify(level);
  assert.notEqual(copy.levels[0]?.objects.at(-1)?.objectId, id);
  const saved = editPrefab(openWorkspace(copy), first, { action: "save", name: "Tree" });
  const placed = editPrefab(saved, { x: 1, z: 5 }, { action: "place", name: "Tree", independent: false });
  assert.notEqual(identify(placed.project).levels[0]?.objects.at(-1)?.objectId, id);
  first.objectId = id;
  const second = level.objects[1];
  assert(second);
  second.objectId = id;
  assert.throws(() => identify(level), /duplicate objectId/);
});

test("merge rejects edit vs delete, missing assets and incompatible concurrent placements", () => {
  const base = identify(sample);
  const left = structuredClone(base),
    right = structuredClone(base);
  const scene = left.levels[0],
    other = right.levels[0];
  assert(scene && other?.objects[0]);
  scene.objects.shift();
  other.objects[0].scale = 0.8;
  assert.throws(() => merge(base, left, right), /objects\/obj_/);
  assert.deepEqual(merge(base, left, right, "ours"), left);
  assert.deepEqual(merge(base, left, right, "theirs"), right);
  const clean = identify(puzzle);
  const removed = structuredClone(clean),
    used = structuredClone(clean);
  removed.assets = removed.assets.filter(a => a.id !== "pine");
  used.levels[0]?.objects.push({ x: 1, z: 1, asset: "pine", objectId: "tree" });
  assert.throws(() => merge(clean, removed, used), /Unknown asset/);
  removed.assets = clean.assets;
  removed.levels[0]?.objects.push({ x: 1, z: 1, asset: "rock", objectId: "stone" });
  assert.throws(() => merge(clean, removed, used), /Overlapping/);
});

test("Git branches compare and merge independent transforms, rules and assets into a playable project", t => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-git-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd },
    );
  const tool = resolve("examples/studio/history.ts");
  const name = "scene file.json";
  const root = process.cwd();
  t.after(() => process.chdir(root));
  process.chdir(cwd);
  const run = (action: string, ...args: string[]) => history([action, name, ...args]);
  const save = (project: Project) => {
    writeFileSync(join(cwd, name), serialize(project));
    git("add", name);
    git("commit", "-qm", "fixture");
  };
  git("init", "-q", "-b", "base");
  const base = identify(puzzle);
  save(base);
  assert.equal(run("format"), serialize(base));
  git("switch", "-qc", "left");
  const a = structuredClone(base),
    b = structuredClone(base);
  const x = a.levels[0],
    y = b.levels[0];
  assert(x?.objects[0] && y?.objects[1] && a.assets[0] && y.rules?.variables[0]);
  x.objects[0].rotation = 90;
  a.assets[0].color = "#123456";
  save(a);
  git("switch", "-qc", "right", "base");
  y.objects[1].scale = 0.75;
  y.rules.variables.push({ name: "extra", initial: true });
  save(b);
  const html = run("diff", "left", "right");
  assert.match(html, /rotation/);
  assert.match(html, /rules/);
  assert.match(html, /123456/);
  assert.equal(html.match(/<svg /g)?.length, 2);
  const output = execFileSync(process.execPath, [tool, "merge", name, "base", "left", "right"], {
    encoding: "utf8",
  });
  const combined = readProject(output);
  assert.deepEqual(combined.assets, a.assets);
  assert.equal(combined.levels[0]?.objects[0]?.rotation, 90);
  assert.equal(combined.levels[0]?.objects[1]?.scale, 0.75);
  assert.deepEqual(combined.levels[0]?.rules, y.rules);
  const game = projectGame(combined);
  const east = { x: 1, z: 0 };
  assert(
    simulate(
      game,
      Array.from({ length: 8 }, () => [east, east]),
    ).won,
  );
  y.objects[0] = { ...x.objects[0], rotation: 180 };
  save(b);
  const failure = spawnSync(process.execPath, [tool, "merge", name, "base", "left", "right"], {
    encoding: "utf8",
  });
  assert.equal(failure.status, 1);
  assert.equal(failure.stdout, "");
  assert.match(failure.stderr, /Conflicts/);
  assert.equal(
    readProject(run("merge", "base", "left", "right", "--theirs")).levels[0]?.objects[0]?.rotation,
    180,
  );
  assert.equal(git("status", "--porcelain").length, 0);
});
test("revision reports escape project and branch text", () => {
  const a = identify(sample);
  const b = structuredClone(a);
  const level = b.levels[0];
  assert(level);
  level.name = "<script>bad()</script>";
  const html = report(a, b, "<script>", "other");
  assert(!html.includes("<script>"));
  assert(html.includes("&lt;script&gt;"));
});

test("new levels never inherit deleted scene identities", () => {
  const saved = editProject(openWorkspace(identify(sample)), "new");
  const recreated = editProject(editProject(saved, "deleteLevel"), "new");
  assert.notEqual(recreated.active, saved.active);
  const twice = editProject(saved, "new");
  assert.equal(new Set(twice.project.levels.map(l => l.name)).size, 3);
});
test("two independent copies cannot silently share groups or reverse appended order", () => {
  const base = identify(sample);
  const left = structuredClone(base),
    right = structuredClone(base);
  const a = left.levels[0],
    b = right.levels[0];
  assert(a && b);
  const x = { objectId: "extra1", x: 1, z: 1, asset: "pine", group: "copy_1" };
  const y = { ...x, objectId: "extra2", x: 2 };
  a.objects.push(x);
  b.objects.push(y);
  assert.throws(() => merge(base, left, right), /group\/copy_1/);
  assert.deepEqual(merge(base, left, right, "theirs"), right);
  const prior = structuredClone(base);
  prior.levels[0]?.objects.push({ ...x, objectId: "original" });
  assert.throws(() => merge(prior, left, right), /group\/copy_1/);
  x.group = "first";
  y.group = "second";
  b.objects.push(x);
  assert.deepEqual(merge(base, left, right), right);
  assert.deepEqual(merge(base, right, left), right);
  a.objects.push(y);
  assert.throws(() => merge(base, left, right), /order/);
  assert.deepEqual(merge(base, left, right, "theirs"), right);
});
