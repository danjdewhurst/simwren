import assert from "node:assert/strict";
import test from "node:test";
import { compare, evaluate, fixture, scoreSession, tasks, version } from "./study/protocol.ts";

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

import { deadline } from "./study/protocol.ts";
import { projectLevel } from "../src/project3d.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { capture } from "./cli-process.ts";

test("standalone levels do not count as project saves and stalled frames do not erase successes", async () => {
  const scene = projectLevel(fixture("rename"));
  scene.name = tasks.rename.name;
  assert.equal(evaluate("rename", scene).failure, "invalid project");
  await assert.rejects(deadline(new Promise(() => {}), 5), /No render progress/);
  const [row] = compare([
    { task: "rename", phase: "cold", authorMs: 42, interventions: 0, measurementFailed: true, failure: null },
  ]);
  assert.equal(row?.completed, 1);
  assert.equal(row?.measurementFailures, 1);
  assert.equal(row?.frameMs, null);
});
test("study CLI rejects invalid envelopes and hides project contents", async t => {
  const dir = mkdtempSync(join(tmpdir(), "study-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "sessions.json");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["test/study/run.ts", ...args], { encoding: "utf8", timeout: 20000 });
  const project = JSON.parse(run("fixture", "rename").stdout);
  project.levels[0].name = "Reed Hollow";
  const valid = {
    version,
    cohort: "agent",
    rows: [
      { task: "rename", phase: "cold", interventions: 0, authorMs: 42, project, private: "sensitiveMarker" },
    ],
  };
  writeFileSync(file, JSON.stringify(valid));
  const result = run("sessions", file);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).version, version);
  assert.equal(JSON.parse(result.stdout).comparison[0].completed, 1);
  assert(!result.stdout.includes("sensitiveMarker"));
  // The runner reads its arguments on import, so each check needs a new copy of the module.
  const { argv } = process;
  t.after(() => {
    process.argv = argv;
  });
  process.argv = [process.execPath, "run.ts", "sessions", file];
  const envelope = /^Error: Expected 1–500 version 2 sessions/;
  for (const [index, [input, message]] of (
    [
      ["sensitiveMarker{", /Expected valid session JSON/],
      [JSON.stringify({ ...valid, version: version - 1 }), envelope],
      [JSON.stringify({ ...valid, cohort: "other" }), envelope],
      [JSON.stringify({ ...valid, rows: Array(501).fill({}) }), envelope],
    ] as const
  ).entries()) {
    writeFileSync(file, input);
    const { stdout, stderr } = await capture(() =>
      assert.rejects(import(`./study/run.ts?check=${index}`), error => {
        // An uncaught error prints this text.
        const text = inspect(error);
        assert.match(text, message);
        return !text.includes("sensitiveMarker");
      }),
    );
    assert.equal(stdout, "");
    assert(!stderr.includes("sensitiveMarker"));
  }
});
