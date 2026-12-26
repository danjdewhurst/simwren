import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import test, { suite } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { WebSocket } from "ws";
import type { DevStatus } from "../src/devtools/model.ts";
import type { Project } from "../src/project.ts";
import { config, entry, fixture, linkedFixture } from "./project-fixture.ts";
import { startDev } from "./dev-process.ts";
import { useCompiler } from "./watch-fixture.ts";

const current = async (port: number): Promise<DevStatus> =>
  (await fetch(`http://127.0.0.1:${port}/simwren-dev/status`)).json();

// Each test has its own project and process, and most of its time is a wait.
suite("dev", { concurrency: 3 }, () => {
  test("dev says once at the start that it cannot watch the project", { timeout: 30000 }, async t => {
    const { cwd, bin, write, stubCompiler } = linkedFixture(t);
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
      await waitForStderr(
        /Error: no watches left\n(?:at .*\n)?Cannot watch the project .* Raise fs\.inotify/,
      );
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

      // The first two builds ran TypeScript. The rest is about the watcher, so a stand-in lists the same files. Like
      // TypeScript, it writes the output again in each build, and that must still start no build.
      useCompiler(
        { file, write },
        `import { globSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
for (const name of globSync("{.,rules,levels}/*.ts")) console.log(resolve(name));
for (const name of globSync("{dist,types}/**/*.{js,ts}")) {
  writeFileSync(name, readFileSync(name));
  console.log("TSFILE: " + resolve(name));
}`,
      );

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

  test("a save during the first build of dev starts another build", { timeout: 30000 }, async t => {
    const { cwd, bin, stubCompiler } = linkedFixture(t);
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

  test("dev keeps running after a promise or timer of the project fails", { timeout: 60000 }, async t => {
    const { cwd, bin, write, stubCompiler } = linkedFixture(t);
    stubCompiler();
    const headers = { "Content-Type": "application/json" };
    const { child, exited, port, until, waitForStderr, stderr } = await startDev(t, cwd, bin);
    try {
      // During the load, the error fails the import, also if only Node names its cause.
      const read = 'import { readFile } from "node:fs/promises";\n';
      const pause = "await new Promise(resolve => setTimeout(resolve, 300));\n";
      write(
        "simwren.ts",
        `async function warm() { throw new Error("cold"); }\nvoid warm();\n${pause}${entry}`,
      );
      let status = await until(data => !data.building && !data.build.ok);
      assert.deepEqual([status.build.code, status.generation], ["game", 1]);
      await waitForStderr(/Error: cold\nat warm \(\.\/simwren\.ts:1:/);
      write("simwren.ts", `${read}const level = readFile("missing.txt");\n${pause}await level;\n${entry}`);
      status = await until(data => data.attempt === 3 && !data.building);
      assert.deepEqual([status.build.code, status.generation], ["game", 1]);
      await waitForStderr(/ENOENT/);

      // Later, the room goes on. Each error appears once in stderr. A slow load can take longer than any fixed delay,
      // so the timers wait for a file.
      const when = (name: string, code: string) =>
        `import { existsSync } from "node:fs"; setInterval(() => { if (existsSync("${name}")) ${code}; }, 50);\n`;
      write("simwren.ts", `${when(".late", 'throw new Error("late")')}${entry}`);
      await until(data => data.generation === 2);
      write(".late", "");
      status = await until(data => data.generation === 2 && !data.room.ok);
      assert.equal(status.room.code, "project");
      assert.match(status.room.message ?? "", /^Error: late\nat .*\.\/simwren\.ts:1:/);
      await delay(300);
      assert.equal(stderr().split("Error: late").length, 2);
      // The debugger does not say that the match stopped.
      const live = async () =>
        (
          await fetch(`http://127.0.0.1:${port}/simwren-dev/live`, { method: "POST", body: "{}", headers })
        ).json();
      assert.equal((await live()).reason, "No match has started.");
      const player = new WebSocket(`ws://127.0.0.1:${port}/play`);
      t.after(() => player.terminate());
      await once(player, "message");
      const match = await live();
      assert.deepEqual([match.ok, match.failed], [true, undefined]);
      // The timer of the replaced copy still throws. It says nothing about the new one.
      write("simwren.ts", entry);
      await until(data => data.generation === 3);
      await delay(300);
      assert.deepEqual((await current(port)).room, { ok: true });

      // Without a line of the project, Node ends the process as usual.
      write("simwren.ts", `${read}${when(".end", 'readFile("missing.txt")')}${entry}`);
      await until(data => data.generation === 4);
      write(".end", "");
      assert.deepEqual(await exited, [1, null]);
      assert.match(stderr(), /ENOENT/);
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
  });

  test("dev reports project code that fails after a stop and exits 1", { timeout: 30000 }, async t => {
    const { cwd, bin, write, stubCompiler } = linkedFixture(t);
    stubCompiler();
    // The timer throws 20 different errors, the most that dev shows for one build. They must not hide the failed save.
    write(
      "simwren.ts",
      `import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
let count = 0;
setInterval(() => { if (existsSync(".go")) throw new Error("timer " + Math.min(++count, 20)); }, 5);
${entry.replace("export default", "const project =")}
export default {
  ...project,
  createHost(files: Parameters<typeof project.createHost>[0]) {
    const host = project.createHost(files);
    host.server.on("close", async () => {
      await writeFile("missing/save.json", "{}").catch(cause => {
        throw new Error("Could not save progress", { cause });
      });
    });
    return host;
  },
};`,
    );
    const { child, exited, waitForStderr, stderr } = await startDev(t, cwd, bin);
    try {
      write(".go", "");
      await waitForStderr(/Error: timer 20\n/);
      child.kill("SIGTERM");
      assert.deepEqual(await exited, [1, null]);
      assert.match(
        stderr(),
        /Error: Could not save progress\nat .*\.\/simwren\.ts:.*\nProject code threw .* then restart dev\.\n/,
      );
      assert.equal(stderr().split("Could not save").length, 2);
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
  });

  test("dev prints a late error of unknown origin once and stops cleanly while timers throw", {
    timeout: 60000,
  }, async t => {
    const { cwd, bin, write, stubCompiler } = linkedFixture(t);
    stubCompiler();
    const { child, exited, port, until, waitForStderr, stderr } = await startDev(t, cwd, bin);
    const throwing = (name: string) => `setInterval(() => { throw new Error("${name}"); }, 20);\n`;
    try {
      // A stack line of a CommonJS file does not name its build.
      write(
        "tool.cjs",
        `const { existsSync } = require("node:fs");
setInterval(() => { if (existsSync(".go")) throw new Error("common"); }, 20);
`,
      );
      write("lazy.ts", `${throwing("lazy")}export {};\n`);
      // The running copy imports a module after a later load failed.
      write(
        "simwren.ts",
        `import { existsSync } from "node:fs";
import "./tool.cjs";
const wait = setInterval(() => {
  if (!existsSync(".go")) return;
  clearInterval(wait);
  void import("./lazy.ts");
}, 20);
${entry}`,
      );
      await until(data => data.generation === 2);
      write("simwren.ts", 'throw new Error("broken");');
      await until(data => !data.building && !data.build.ok);
      write(".go", "");
      await waitForStderr(/Error: common\nat .*\.\/tool\.cjs:2:.*\n.*can belong to another build/);
      await waitForStderr(/Error: lazy\nat .*\.\/lazy\.ts:1:.*\n.*can belong to another build/);
      // A build that works does not repeat them.
      write("simwren.ts", entry);
      await until(data => data.generation === 3);
      await delay(300);
      for (const name of ["common", "lazy"]) assert.equal(stderr().split(`Error: ${name}`).length, 2, name);
      assert.deepEqual((await current(port)).room, { ok: true });

      child.kill("SIGTERM");
      assert.deepEqual(await exited, [0, null]);
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
  });
});
