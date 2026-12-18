import assert from "node:assert/strict";
import test from "node:test";
import { readDraft, sourceKey } from "../examples/studio/drafts.ts";
import { sample } from "../examples/studio/sample.ts";
import { parseProject } from "../src/project3d.ts";

test("draft identity follows validated source content, independent of filename and whitespace", async () => {
  const project = parseProject(sample);
  const key = await sourceKey(project);
  assert.match(key, /^simwren\.studio\.[a-f0-9]{64}$/);
  assert.equal(await sourceKey(parseProject(JSON.parse(JSON.stringify(project, null, 2)))), key);
  assert.notEqual(await sourceKey(parseProject({ ...sample, name: "Another export" })), key);
});
test("draft recovery validates the envelope, project and active level", () => {
  const project = parseProject(sample);
  const draft = {
    version: 1,
    key: "source",
    id: "revision",
    project,
    active: project.start,
    exported: false,
  };
  assert.deepEqual(readDraft(JSON.stringify(draft), "source"), {
    project,
    active: project.start,
    exported: false,
  });
  for (const patch of [
    { version: 2 },
    { key: "other" },
    { active: "missing" },
    { project: { ...project, levels: [] } },
    { exported: 1 },
    { id: null },
  ])
    assert.throws(() => readDraft(JSON.stringify({ ...draft, ...patch }), "source"));
  assert.throws(() => readDraft("{", "source"));
});
