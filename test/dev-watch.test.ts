import assert from "node:assert/strict";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import type { DevStatus } from "../src/devtools/model.ts";
import type { Project } from "../src/project.ts";
import { config, entry, fixture } from "./project-fixture.ts";
import { startDev } from "./dev-process.ts";

test("dev says once at the start that it cannot watch the project", { timeout: 30000 }, async t => {
  const { cwd, bin, write, stubCompiler } = fixture(t);
  stubCompiler();
  // The project loads before the watcher starts, so it can stand in for a system without free watches.
  write(
    "simwren.ts",
    `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
fs.watch = () => { throw Object.assign(new Error("no watches left"), { code: "ENOSPC" }); };
syncBuiltinESMExports();
${entry}`,
  );
  const { child, exited, until, waitForStderr, stderr } = await startDev(t, cwd, bin);
  try {
    await waitForStderr(/Error: no watches left\n(?:at .*\n)?Cannot watch the project .* Raise fs\.inotify/);
    await until(data => !data.watch.ok);
    assert.equal(stderr().split("Cannot watch").length, 2);
  } finally {
    child.kill("SIGTERM");
    assert.deepEqual(await exited, [0, null]);
  }
});

test("dev rebuilds for build inputs only, including nested helpers, renames and new directories", {
  timeout: 60000,
}, async t => {
  const { cwd, bin, write, file } = fixture(t);
  // Declarations that tsc writes inside the project must not start another build.
  write(
    "tsconfig.json",
    JSON.stringify({
      ...config,
      compilerOptions: { ...config.compilerOptions, declaration: true, declarationDir: "types" },
    }),
  );
  // The rules revision reads a nested helper and a level module in their own directories.
  mkdirSync(file("rules"));
  mkdirSync(file("levels"));
  write("rules/bonus.ts", "export const bonus = 0;\n");
  write("levels/one.ts", 'export const level = "one";\n');
  write(
    "simwren.ts",
    entry
      .replace(
        'import { game } from "./game.ts";',
        'import { game } from "./game.ts";\nimport { bonus } from "./rules/bonus.ts";\nimport { level } from "./levels/one.ts";',
      )
      .replace('rulesRevision: "1"', 'rulesRevision: "1-" + bonus + "-" + level'),
  );
  const { child, exited, port, until } = await startDev(t, cwd, bin);
  try {
    const dev = `http://127.0.0.1:${port}/simwren-dev/`;
    const json = { "Content-Type": "application/json" };
    assert.equal((await until()).generation, 1);
    assert(existsSync(file("types/game.d.ts")));
    // Save a recorded match while dev runs, as the starter README suggests. It does not rebuild.
    const { default: project }: { default: Project } = await import(pathToFileURL(file("simwren.ts")).href);
    const match = JSON.stringify(project.playtest().trace);
    write("match.json", match);
    const opened = await fetch(`${dev}trace`, { method: "POST", headers: json, body: match });
    const body = JSON.stringify({ trace: (await opened.json()).trace });
    const rules = async () =>
      (await (await fetch(`${dev}replay`, { method: "POST", headers: json, body })).json()).rulesRevision;
    assert.equal(await rules(), "1-0-one");

    // Editor files, dependencies, output and docs do not rebuild. A real edit after them is the barrier.
    mkdirSync(file("node_modules/x"), { recursive: true });
    write("node_modules/x/x.js", "x");
    write("game.ts.swp", "x");
    write("README.md", "# Edited");
    mkdirSync(file("dist"), { recursive: true });
    write("dist/x.js", "x");
    write("rules/bonus.ts", "export const bonus = 1;\n");
    const nested = await until(data => data.generation === 2);
    assert.deepEqual(nested.changed, ["rules/bonus.ts"]);
    assert.equal(nested.attempt, 2);
    assert.equal(await rules(), "1-1-one");

    // A rename save replaces the file in one step.
    write("rules/bonus.ts.tmp", "export const bonus = 2;\n");
    renameSync(file("rules/bonus.ts.tmp"), file("rules/bonus.ts"));
    const renamed = await until(data => data.generation === 3);
    assert(renamed.changed.includes("rules/bonus.ts"), renamed.changed.join());
    assert.equal(renamed.attempt, 3);
    assert.equal(await rules(), "1-2-one");

    // rm -rf levels && mkdir levels: later edits in the new directory still reload.
    rmSync(file("levels"), { recursive: true });
    mkdirSync(file("levels"));
    write("levels/one.ts", 'export const level = "two";\n');
    await until(data => !data.building && data.build.ok && data.generation > 3);
    assert.equal(await rules(), "1-2-two");
    const generation = (await (await fetch(`${dev}status`)).json()).generation;
    write("levels/one.ts", 'export const level = "three";\n');
    const edited = await until(data => !data.building && data.generation > generation);
    assert(edited.changed.includes("levels/one.ts"), edited.changed.join());
    assert.equal(await rules(), "1-2-three");
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
});

const current = async (port: number): Promise<DevStatus> =>
  (await fetch(`http://127.0.0.1:${port}/simwren-dev/status`)).json();

test("a save during the first build of dev starts another build", { timeout: 30000 }, async t => {
  const { cwd, bin, stubCompiler } = fixture(t);
  // The first compile reads the sources. Then the author saves one and adds another.
  stubCompiler(`import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
for (const name of ["simwren", "game", "client"]) console.log(resolve(name + ".ts") + "\\nTSFILE: " + resolve("dist", name + ".js"));
if (!existsSync("tests.ts")) {
  appendFileSync("client.ts", "\\n// saved\\n");
  writeFileSync("tests.ts", "export {};");
  await new Promise(resolve => setTimeout(resolve, 500));
}`);
  const { child, exited, port, until } = await startDev(t, cwd, bin);
  try {
    const status = await until(data => data.generation === 2);
    assert.deepEqual(status.changed, ["client.ts", "tests.ts"]);
    assert.equal(status.attempt, 2);
    await delay(500);
    assert.equal((await current(port)).attempt, 2);
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
});
