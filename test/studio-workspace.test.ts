import assert from "node:assert/strict";
import test from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { editLevel, editProject, openWorkspace } from "../examples/studio/workspace.ts";
import { parseProject, projectLevel } from "../src/project3d.ts";

test("level identity survives renames, reorder and start deletion", () => {
  const first = openWorkspace(parseProject(sample));
  assert.throws(() => editProject(first, "deleteLevel"), /at least one/);
  assert.throws(() => editProject(first, "earlier"), /end/);
  const copy = editProject(first, "copyLevel");
  assert.notEqual(copy.active, first.active);
  const renamed = editLevel(copy, { ...projectLevel(copy.project, copy.active), name: "Canopy" });
  const earlier = editProject(editProject(renamed, "startLevel"), "earlier");
  assert.equal(earlier.project.levels[0]?.id, copy.active);
  assert.equal(projectLevel(earlier.project).name, "Canopy");
  assert.deepEqual(editProject(earlier, "deleteLevel"), first);
  assert.equal(copy.project.levels[1]?.name, "Sunrise Grove copy");
});

test("a shared edit validates inactive levels before replacing the workspace", () => {
  const next = editProject(openWorkspace(parseProject(sample)), "new");
  const blank = projectLevel(next.project, next.active);
  assert.equal(blank.objects.length, 0);
  assert.throws(() => editLevel(next, { ...blank, assets: [] }), /levels\[0\].*Unknown asset/);
  assert.throws(
    () => editLevel(next, { ...blank, assets: blank.assets.map(p => ({ ...p, width: 8 })) }),
    /levels\[0\]/,
  );
  assert.deepEqual(projectLevel(next.project), sample);
  const changed = editLevel(next, { ...blank, assets: blank.assets.map(p => ({ ...p, color: "#aaaabb" })) });
  assert.equal(projectLevel(changed.project).assets[0]?.color, "#aaaabb");
  assert.deepEqual(projectLevel(next.project), sample);
});

test("copy names keep full Unicode characters within the name limit", () => {
  const prefix = "a".repeat(58);
  const workspace = openWorkspace(parseProject({ ...sample, name: prefix + "🌳" }));
  const copy = editProject(workspace, "copyLevel");
  assert.equal(projectLevel(copy.project, copy.active).name, prefix + " copy");
});
