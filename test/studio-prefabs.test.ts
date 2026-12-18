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

test("an added door inherits the independent switch circuit after reopen", () => {
  const level = structuredClone(puzzle);
  const handler = level.rules?.handlers[0];
  assert(handler);
  handler.conditions = [{ channel: 3, active: false }];
  handler.actions.push({ channel: 4, active: true });
  level.objects.push({ asset: "crate", x: 6, z: 4 });
  for (const obj of level.objects) if (obj.z === 4) obj.group = "gate";
  const original = editPrefab(openWorkspace(parseProject(level)), anchor, { action: "save", name });
  const copy = editPrefab(original, anchor, { action: "duplicate", to: target, independent: true });
  const reopened = openWorkspace(readProject(JSON.stringify(copy.project)));
  const changed = editPrefab(
    reopened,
    { x: 6, z: 4 },
    { action: "update", changes: { role: "door", channel: 1 } },
  );
  assert.deepEqual(
    selection(changed, target).members.map(p => p.channel),
    [5, 6, 5],
  );
  const another = editPrefab(changed, { x: 1, z: 12 }, { action: "place", name, independent: true });
  assert.deepEqual(
    selection(another, { x: 1, z: 12 }).members.map(p => p.channel),
    [7, 8, 7],
  );
});

test("a moved prefab grows beyond the original anchor but stays on the live terrain", () => {
  const level = structuredClone(puzzle);
  const edge = { x: 1, z: 12 };
  level.objects.push({ asset: "crate", ...edge });
  const origin = editPrefab(openWorkspace(parseProject(level)), edge, { action: "save", name });
  const draft = exportStandalone(origin);
  transform(draft, edge, target, "move");
  const changed = editPrefab(editLevel(origin, draft), target, { action: "update", changes: { scale: 3 } });
  assert.equal(selection(changed, target).object?.scale, 3);
  assert.throws(() => editPrefab(changed, edge, { action: "place", name, independent: false }), /outside/);
});

test("SDK rejects sparse override keys before serialization", () => {
  const origin = saved();
  const link = selection(origin, anchor).link;
  assert(link);
  link.overrides[0] = Array(1);
  assert.throws(() => parseProject(origin.project), /Invalid prefab overrides/);
});

test("a reset member keeps its template channel through unrelated template edits", () => {
  const origin = saved();
  const placed = editPrefab(origin, target, { action: "place", name, independent: true });
  const reset = editPrefab(placed, target, { action: "reset" });
  const resized = editPrefab(reset, anchor, { action: "update", changes: { scale: 0.75 } });
  assert.equal(selection(resized, target).object?.channel, undefined);
  assert.deepEqual(selection(resized, target).link?.overrides[0], []);
});

function singleSwitch() {
  const level = structuredClone(puzzle);
  delete level.rules;
  level.gems = [{ x: 12, z: 10 }];
  level.objects = [{ asset: "crate", ...anchor, role: "switch", channel: 1 }];
  return editPrefab(openWorkspace(parseProject(level)), anchor, { action: "save", name });
}

test("an independent duplicate does not copy a dormant channel assignment", () => {
  const placed = editPrefab(singleSwitch(), target, { action: "place", name, independent: true });
  const inactive = editPrefab(placed, anchor, {
    action: "update",
    changes: { role: undefined, channel: undefined },
  });
  const other = { x: 11, z: 4 };
  const copy = editPrefab(inactive, target, { action: "duplicate", to: other, independent: true });
  const active = editPrefab(copy, anchor, { action: "update", changes: { role: "switch", channel: 1 } });
  assert.deepEqual(
    exportStandalone(active).objects.map(o => o.channel),
    [1, 2, 3],
  );
});

test("an independent copy can take the last free channel in another level", () => {
  const inactive = editPrefab(singleSwitch(), anchor, {
    action: "update",
    changes: { role: undefined, channel: undefined },
  });
  const next = editProject(inactive, "new");
  const level = exportStandalone(next);
  level.objects = Array.from({ length: 7 }, (_, i) => ({
    asset: "crate",
    role: "switch",
    channel: i + 1,
    x: i + 1,
    z: 2,
  }));
  const placed = editPrefab(editLevel(next, level), target, { action: "place", name, independent: true });
  const changed = editPrefab({ ...placed, active: inactive.active }, anchor, {
    action: "update",
    changes: { role: "door", channel: 8 },
  });
  assert.equal(selection({ ...changed, active: next.active }, target).object?.channel, 8);
});

test("unused templates must fit somewhere on the grid", () => {
  const project = singleSwitch().project;
  const assets = project.assets.map(a => (a.id === "crate" ? { ...a, width: 8, depth: 8 } : a));
  const prefabs = [{ name, objects: [{ asset: "crate", ...target, scale: 4 }] }];
  const levels = project.levels.map(l => ({ ...l, objects: [], instances: [] }));
  assert.throws(() => parseProject({ ...project, assets, prefabs, levels }), /fit/);
});
