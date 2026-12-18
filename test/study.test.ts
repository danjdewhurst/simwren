import assert from "node:assert/strict";
import test from "node:test";
import { compare, evaluate, fixture, scoreSession, tasks } from "./study/protocol.ts";

test("the held-out project needs both the original and a playable copy as start", () => {
  const project = fixture("fork");
  const first = project.levels[0];
  assert(first);
  const copy = { ...structuredClone(first), id: "copy", name: tasks.fork.name };
  project.levels.push(copy);
  assert.equal(evaluate("fork", project).failure, "wrong edit");
  project.start = copy.id;
  assert.equal(evaluate("fork", project).failure, null);
  first.name = "Changed";
  assert.equal(evaluate("fork", project).failure, "wrong edit");
  assert.equal(evaluate("fork", {}).failure, "invalid project");
});

test("synthetic author sessions separate failures, held-out tasks and cold/warm metrics", () => {
  const project = fixture("rename");
  const scene = project.levels[0];
  assert(scene);
  scene.name = tasks.rename.name;
  const row = { task: "rename", phase: "cold", authorMs: 10, interventions: 0, project, private: "secret" };
  const pass = scoreSession(row);
  assert(!("private" in pass || "project" in pass));
  const reports = compare([
    pass,
    scoreSession({ ...row, project: {}, authorMs: 20, interventions: 2 }),
    scoreSession({ ...row, phase: "warm" }),
    scoreSession({ task: "fork", phase: "cold", authorMs: 540000, interventions: 0, failure: "timeout" }),
  ]);
  const [cold, warm, held, empty] = reports;
  assert.equal(cold?.attempts, 2);
  assert.equal(cold?.completed, 1);
  assert.deepEqual(cold?.authorMs, { n: 2, mean: 15, variance: 50 });
  assert.equal(cold?.interventions?.mean, 1);
  assert.equal(cold?.tickUs?.n, 1);
  assert.equal(cold?.frameMs, null);
  assert.deepEqual(cold?.failures, { "invalid project": 1 });
  assert.equal(warm?.authorMs?.variance, null);
  assert.deepEqual(held?.failures, { timeout: 1 });
  assert.equal(empty?.authorMs, null);
  for (const change of [
    { task: "other" },
    { phase: 0 },
    { interventions: -1 },
    { authorMs: NaN },
    { failure: "timeout" },
    { project: undefined },
  ])
    assert.throws(() => scoreSession({ ...row, ...change }));
});
