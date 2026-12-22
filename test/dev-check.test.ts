import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";

import { entry, fixture, game } from "./project-fixture.ts";

test("check uses strict TypeScript, bounded bots and replay before it reports success", t => {
  const { run, write } = fixture(t);
  const checked = run(["check"]);
  assert.deepEqual(checked.result, {
    ok: true,
    gameId: "consumer",
    ticks: 1,
    repeatable: true,
    report: { complete: true },
  });
  assert.match(checked.stderr, /project loaded/);

  write("simwren.ts", entry.replace("Number(view) + 1", "Number(view) + 2"));
  const invalid = run(["check"], 1).result;
  assert.equal(invalid.code, "input");
  assert.equal(invalid.tick, 1);
  assert.match(invalid.reason, /slot 0/);
  write("simwren.ts", entry.replace("maxTicks: 2", "maxTicks: 0"));
  assert.equal(run(["check"], 1).result.code, "budget");
  write("simwren.ts", entry.replace("state.hidden === 1 })", "Number.NaN })"));
  assert.match(run(["check"], 1).result.reason, /summary\.report\.complete/);
  write("simwren.ts", entry);
  write("game.ts", "let count = 0;\n" + game.replace("s.hidden +", "count++ + s.hidden +"));
  assert.equal(run(["check"], 1).result.code, "repeatability");
});

test("check and playtest reject rules that edit the existing state in place", t => {
  const { run, write, file } = fixture(t);
  const edited = game.replace(/step: \(s(.*?)\) => \(/, "step: (s$1) => (s.hidden++, ");
  assert.notEqual(edited, game);
  write("game.ts", edited);
  for (const args of [["check"], ["playtest", "--record-failure", file("failure.json")]]) {
    assert.deepEqual(run(args, 1).result, {
      ok: false,
      code: "mutation",
      reason: "Tick 1: step changed the existing state at $.hidden.",
      nextStep: "Copy the data before you change it.",
      tick: 1,
      target: "state",
      path: "$.hidden",
    });
  }
  assert(!existsSync(file("failure.json")));
});

test("commands report an import that never settles and exit despite open project handles", t => {
  const { run, write } = fixture(t);
  write("simwren.ts", entry + "\nsetInterval(() => {}, 1000);");
  assert.equal(run(["check"]).result.repeatable, true);
  assert.equal(run(["playtest"]).result.repeatable, true);
  // Finite project work after the result still completes.
  write("simwren.ts", entry + '\nsetTimeout(() => console.error("late work"), 300);');
  assert.match(run(["check"]).stderr, /late work/);
  write("simwren.ts", entry + "\nawait new Promise(() => {});");
  const { result } = run(["check"], 1);
  assert.equal(result.code, "game");
  assert.match(result.reason, /import never finished/);
  assert.match(result.nextStep, /top-level await/);
});

test("a compiler spawn failure without pipes returns a build failure", t => {
  const { cwd } = fixture(t);
  // Isolate the built-in module override from other builds. EMFILE can leave both pipes absent.
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import childProcess from "node:child_process";
    import { EventEmitter } from "node:events";
    import { syncBuiltinESMExports } from "node:module";
    import { buildProject } from "./node_modules/simwren/dist/src/dev.js";
    childProcess.spawn = () => {
      const child = new EventEmitter();
      process.nextTick(() => child.emit("error", new Error("EMFILE")));
      return child;
    };
    syncBuiltinESMExports();
    const result = await buildProject();
    assert.equal(result.ok, false);
    assert.equal(result.code, "build");
  `,
    ],
    { cwd, encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
});
