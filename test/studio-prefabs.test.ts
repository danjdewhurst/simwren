import assert from "node:assert/strict";
import test from "node:test";
import { editPrefab, selection } from "../examples/studio/prefabs.ts";
import { editLevel, editProject, exportStandalone, openWorkspace } from "../examples/studio/workspace.ts";
import { transform } from "../examples/studio/transform.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { parseProject, projectLevel, readProject } from "../src/project3d.ts";

const anchor = { x: 4, z: 4 };
const target = { x: 6, z: 9 };
const name = "Puzzle gate";
function saved() {
  const level = structuredClone(puzzle);
  level.objects.push({ asset: "crate", x: 6, z: 4, role: "dynamic", mass: 2, impulseX: 4, friction: 0.3 });
  for (const p of level.objects) if (p.z === 4) p.group = "gate";
  return editPrefab(openWorkspace(parseProject(level)), anchor, { action: "save", name });
}
test("linked groups keep independent channels, poses, physics and per-field overrides across levels", () => {
  const origin = saved();
  const placed = editPrefab(editProject(origin, "new"), target, { action: "place", name, independent: true });
  const level = projectLevel(placed.project, placed.active);
  transform(level, target, target, "rotate");
  const rotated = editLevel(placed, level);
  const body = { x: 6, z: 7 };
  const local = editPrefab(rotated, body, { action: "override", changes: { mass: 5 } });
  const copy = editPrefab(local, target, { action: "duplicate", to: { x: 13, z: 10 }, independent: true });
  assert.deepEqual(
    selection(copy, { x: 13, z: 10 }).members.map(o => [o.channel, o.rotation]),
    [
      [3, 90],
      [4, 90],
      [undefined, 90],
    ],
  );
  const update = editPrefab(copy, body, { action: "update", changes: { mass: 7, impulseX: 9 } });
  const reopened = { ...update, project: readProject(JSON.stringify(update.project)) };
  assert.deepEqual(reopened, update);
  const standalone = exportStandalone(reopened);
  assert(!("instances" in standalone));
  assert.deepEqual(
    standalone.objects.filter(o => o.role === "dynamic").map(o => [o.mass, o.impulseX, o.friction]),
    [
      [5, 9, 0.3],
      [5, 9, 0.3],
    ],
  );
  assert.equal(projectLevel(update.project).objects.at(-1)?.mass, 7);
  assert.deepEqual(projectLevel(update.project).rules, puzzle.rules);
  const reset = editPrefab(update, body, { action: "reset" });
  assert.equal(selection(reset, body).object?.mass, 7);
  const detached = editPrefab(reset, target, { action: "detach" });
  const changed = editPrefab(detached, { x: 13, z: 8 }, { action: "update", changes: { impulseX: 2 } });
  assert.equal(selection(changed, body).object?.impulseX, 9);
  assert.equal(selection(changed, target).link, undefined);
  assert.equal(exportStandalone(editPrefab(changed, { x: 13, z: 8 }, { action: "erase" })).objects.length, 3);
  assert.equal(selection(origin, anchor).members.length, 3);
});
test("channels can stay shared or skip occupied circuits and custom rule channels", () => {
  const origin = saved();
  const shared = editPrefab(origin, target, { action: "place", name, independent: false });
  const isolated = editPrefab(origin, target, { action: "place", name, independent: true });
  assert.deepEqual(
    selection(shared, target).members.map(o => o.channel),
    [undefined, 2, undefined],
  );
  assert.deepEqual(
    selection(isolated, target).members.map(o => o.channel),
    [3, 4, undefined],
  );
  let full = isolated;
  for (const x of [1, 12])
    full = editPrefab(full, { x, z: 13 }, { action: "place", name, independent: true });
  assert.throws(
    () => editPrefab(full, { x: 12, z: 4 }, { action: "place", name, independent: true }),
    /No free channel/,
  );
});
test("invalid placements, remote footprints, recursive references and broken links fail atomically", () => {
  const origin = saved();
  const second = editPrefab(
    editProject(origin, "new"),
    { x: 1, z: 3 },
    { action: "place", name, independent: true },
  );
  const current = { ...second, active: origin.active };
  const before = structuredClone(current);
  assert.throws(
    () => editPrefab(current, anchor, { action: "update", changes: { scale: 3 } }),
    /levels\[1\].*outside/,
  );
  assert.throws(
    () => editPrefab(current, anchor, { action: "place", name, independent: false }),
    /Overlapping/,
  );
  assert.throws(() => editPrefab(current, anchor, { action: "save", name }), /ordinary/);
  assert.throws(() => editPrefab(current, anchor, { action: "erase" }), /rules|switch|event/i);
  const template = current.project.prefabs?.[0];
  assert(template);
  for (const invalid of [
    { ...template, instances: [{ name }] },
    { name, objects: [{ ...template.objects[0], prefab: name }] },
    { name, objects: [template.objects[0], template.objects[0]] },
  ])
    assert.throws(() => parseProject({ ...current.project, prefabs: [invalid] }), /Nested|Overlapping/);
  const broken = structuredClone(current);
  const item = selection(broken, anchor).object;
  assert(item);
  item.scale = 1.25;
  assert.throws(() => parseProject(broken.project), /mismatch/);
  assert.deepEqual(current, before);
});
