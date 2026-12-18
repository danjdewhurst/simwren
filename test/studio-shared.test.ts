import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createStudioHost, parseMembers } from "../examples/studio/serve.ts";
import { parseProject, type Project } from "../src/project3d.ts";

test("shared Studio authenticates edits, detects stale deletes and isolates author history", async t => {
  const members = ["A", "B", "V"].map(name => ({
    name,
    token: name.repeat(32),
    role: name === "V" ? "viewer" : "editor",
  }));
  const { server, sockets } = createStudioHost(undefined, members);
  t.after(() => {
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port + "/sync";
  function send(name: string, data: unknown, origin = new URL(url).origin) {
    return fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + name.repeat(32), Origin: origin },
      body: JSON.stringify(data),
    });
  }
  async function sync(name: string, data: unknown = {}) {
    const response = await send(name, data);
    assert.equal(response.status, 200);
    return (await response.json()) as {
      project: Project;
      revision: string;
      owner: string;
      conflict: boolean;
      blocked: boolean;
      people: { name: string; selection: string }[];
    };
  }
  const start = await sync("A", { selection: { level: "level-1", x: 2, z: 3 } });
  assert.equal((await sync("B")).people[0]?.selection, "Sunrise Grove · X 2 Z 3");
  const edit = (base: string, project: Project) => ({ base, action: "edit", project, id: randomUUID() });
  const history = (base: string, action = "undo") => ({ base, action, id: randomUUID() });
  const a = parseProject(start.project);
  const scene = a.levels[0];
  assert(scene);
  const first = scene.objects[0];
  assert(first);
  first.scale = 1.5;
  const write = edit(start.revision, a);
  assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 403);
  assert.equal((await send("X", {})).status, 403);
  assert.equal((await send("A", write, "https://example.org")).status, 403);
  assert.equal((await send("V", { ...write, role: "editor" })).status, 403);
  assert.equal((await send("V", history(start.revision))).status, 403);
  assert.equal((await send("A", { ...write, project: {} })).status, 400);
  const one = await sync("A", write);
  const duplicate = await sync("A", write);
  assert.equal(duplicate.revision, one.revision);
  assert.equal(duplicate.conflict, false);
  const b = parseProject(start.project);
  b.levels[0]?.objects.shift();
  const stale = await sync("B", edit(start.revision, b));
  assert(stale.conflict);
  assert.deepEqual(stale.project, one.project);
  const other = parseProject(one.project);
  other.levels[0]?.objects.splice(1, 1);
  const two = await sync("B", edit(one.revision, other));
  assert.equal(two.owner, "B");
  const view = await sync("V", { selection: { level: "level-1", x: 2, z: 3 } });
  assert.match(view.people.find(p => p.name === "V")?.selection ?? "", /edited by A/);
  const request = history(two.revision);
  const undo = await sync("A", request);
  assert.equal(undo.project.levels[0]?.objects[0]?.scale, undefined);
  assert.equal(undo.project.levels[0]?.objects.length, scene.objects.length - 1);
  const renamed = parseProject(undo.project);
  const level = renamed.levels[0];
  assert(level);
  level.name = "Renamed";
  const newer = await sync("B", edit(undo.revision, renamed));
  const retry = await sync("A", request);
  assert.equal(retry.conflict, false);
  assert.equal(retry.revision, newer.revision);
  assert.deepEqual(retry.project, renamed);
  const reset = await sync("B", history(newer.revision));
  const redo = await sync("A", history(reset.revision, "redo"));
  assert.deepEqual(redo.project, two.project);
  const changed = parseProject(redo.project);
  const obj = changed.levels[0]?.objects[0];
  assert(obj);
  obj.scale = 1.25;
  const scaled = await sync("A", edit(redo.revision, changed));
  const ordered = await sync("B", history(scaled.revision));
  assert.deepEqual(ordered.project.levels[0]?.objects, [obj, ...scene.objects.slice(1)]);
  const restored = await sync("A", history(ordered.revision));
  assert.deepEqual(restored.project, one.project);
  const deleted = await sync("B", edit(restored.revision, b));
  assert((await sync("A", history(deleted.revision))).blocked);
  for (const name of ["A", "B", "V"]) assert.deepEqual(parseProject((await sync(name)).project), b);
  const replaced = await sync("B", edit(deleted.revision, one.project));
  assert((await sync("A", history(replaced.revision))).blocked);
  const named = parseProject(one.project);
  const firstLevel = named.levels[0];
  assert(firstLevel);
  firstLevel.name = "Another";
  const rename = await sync("A", edit(replaced.revision, named));
  const revert = await sync("B", edit(rename.revision, one.project));
  const again = await sync("B", edit(revert.revision, named));
  assert((await sync("A", history(again.revision))).blocked);
  const left = parseProject(named);
  left.levels[0]?.objects.shift();
  const removeFirst = await sync("A", edit(again.revision, left));
  const right = parseProject(left);
  right.levels[0]?.objects.splice(1, 1);
  const removeThird = await sync("B", edit(removeFirst.revision, right));
  const undoFirst = await sync("A", history(removeThird.revision));
  assert.equal(undoFirst.blocked, false);
  assert.deepEqual(
    undoFirst.project.levels[0]?.objects,
    named.levels[0]?.objects.filter((_, i) => i !== 2),
  );
});

test("membership errors omit file contents", () => {
  assert.throws(() => parseMembers('{"token":"PRIVATE" bad}'), {
    message: "Invalid JSON in SIMWREN_STUDIO_MEMBERS file.",
  });
});
