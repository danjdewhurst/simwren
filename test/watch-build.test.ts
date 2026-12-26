import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs, { existsSync, mkdirSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { maxStaleBuilds } from "../src/dev.ts";
import type { Project } from "../src/project.ts";
import { game } from "./project-fixture.ts";
import { checkNumbers, holdTimers, host, revision, skipCompile, useCompiler } from "./watch-fixture.ts";

test("a build that its own tools keep changing stops after a few attempts and says so", {
  timeout: 60000,
}, async t => {
  // The pause before the last build.
  const pause = holdTimers(t, 1000);
  let writes = 0;
  let tool = true;
  const { write, until, reports, loaded, settle } = await host(
    t,
    {
      compiled() {
        // A tool rewrites a source after every compile, so each build is stale before it can run.
        if (tool) write("game.ts", `${game}\n// ${++writes}\n`);
      },
    },
    skipCompile,
  );
  write("simwren.ts", revision("2"));
  const stuck = await until(status => !status.building && !status.build.ok);
  assert.equal(stuck.generation, 1);
  assert.equal(stuck.build.code, "build");
  assert.match(stuck.build.reason ?? "", new RegExp(`each of ${maxStaleBuilds} builds in a row`));
  assert.match(stuck.build.nextStep ?? "", /last successful build keeps running/);
  // One more build follows after a pause. The late events of the tool do not start another series.
  assert.equal(pause.waiting(), 1);
  pause.run();
  await until(status => !status.building && status.attempt > stuck.attempt);
  await delay(500);
  const quiet = await settle();
  assert.equal(pause.waiting(), 0);
  assert.equal(quiet.attempt, 1 + maxStaleBuilds + 1);
  assert.equal(quiet.build.ok, false);
  assert.equal(reports.filter(event => !event.ok && /in a row/.test(event.reason)).length, 1);
  assert.equal(reports.length, 1);
  // The next save builds again.
  tool = false;
  write("simwren.ts", revision("3"));
  await until(status => !status.building && status.build.ok && loaded.includes("3"));
  assert.equal(loaded.at(-1), "3");
});

test("separate saves during every build still get a build of the last one", {
  timeout: 60000,
}, async t => {
  let saves = 1;
  const { write, until, loaded, settle } = await host(
    t,
    {
      async compiled() {
        if (saves > maxStaleBuilds) return;
        write("simwren.ts", revision(String(++saves)));
        // The watcher reports this save while the build still runs.
        await delay(60);
      },
    },
    skipCompile,
  );
  write("simwren.ts", revision("1"));
  const last = await until(status => status.generation === 2);
  assert.equal(last.attempt, 1 + maxStaleBuilds + 1);
  assert.deepEqual(loaded, ["1", String(saves)]);
  assert.equal((await settle()).generation, 2);
});

/** Replace the system watcher. The result reports an event for a path in the project. */
function fakeWatcher(t: TestContext) {
  let listener: (event: string, name: string) => void = assert.fail;
  const watching = t.mock.method(fs, "watch", (path: string, _options: object, listen: typeof listener) => {
    // Linux has another watcher for each directory.
    if (path === ".") listener = listen;
    return Object.assign(new EventEmitter(), { close() {} });
  });
  syncBuiltinESMExports();
  t.after(() => {
    watching.mock.restore();
    syncBuiltinESMExports();
  });
  return (event: string, name: string) => listener(event, name);
}

test("a save that the system reports late, twice or never gets one build", { timeout: 30000 }, async t => {
  // macOS can lose events while a watcher starts and can deliver events from before its start.
  const listener = fakeWatcher(t);
  const { write, until, watch, settle } = await host(t, {}, project => {
    skipCompile(project);
    mkdirSync(project.file("art"));
    project.write("art/hero.png", "first");
    project.write(
      "assets.json",
      JSON.stringify({ version: 1, assets: [{ name: "hero", type: "image", file: "art/hero.png" }] }),
    );
  });
  for (const file of ["game.ts", "index.html", "simwren.ts", "art"]) listener("rename", file);
  assert.equal(watch.status().building, false);
  write("simwren.ts", revision("2"));
  const found = await until(status => status.generation === 2);
  assert.deepEqual([found.attempt, found.changed], [2, ["simwren.ts"]]);
  listener("change", "simwren.ts");
  assert.equal((await settle()).attempt, 2);
  // A new save of the same file still counts. An event for its directory names the file.
  write("art/hero.png", "second");
  listener("rename", "art");
  const again = await until(status => status.generation === 3);
  assert.deepEqual(again.changed, ["art/hero.png"]);
});

test("a save after the compile and before the import never runs unchecked sources", {
  timeout: 60000,
}, async t => {
  let saved = false;
  const { write, until, loaded, watch } = await host(
    t,
    {
      compiled() {
        // The editor saves a type error after tsc read the earlier source.
        if (saved) return;
        saved = true;
        write("simwren.ts", `const unchecked: number = "x";\n${revision("unchecked")}`);
      },
    },
    checkNumbers,
  );
  write("simwren.ts", revision("2"));
  const failed = await until(status => !status.building && !status.build.ok);
  assert.equal(failed.generation, 1);
  assert.equal(failed.build.ok, false);
  assert.equal(failed.build.file, "simwren.ts");
  assert(failed.attempt >= 3, `attempt ${failed.attempt}`);
  assert(!loaded.includes("unchecked"), loaded.join());
  write("simwren.ts", revision("3"));
  const fixed = await until(status => status.generation === 2);
  assert.equal(fixed.build.ok, true);
  assert.deepEqual(loaded, ["1", "3"]);
  assert.equal(watch.status().generation, 2);
});

test("an edit during import discards the stale room before publication", { timeout: 30000 }, async t => {
  let first = true;
  const { load, loaded, write, reports, until, settle } = await host(
    t,
    {
      async load(key) {
        const candidate = await load(key);
        if (first) {
          first = false;
          write("simwren.ts", revision("3"));
          // Let the file event reach the watcher before the debounce timer fires.
          await delay(30);
        }
        return candidate;
      },
    },
    skipCompile,
  );
  write("simwren.ts", revision("2"));
  await until(status => status.generation === 2);
  assert.equal((await settle()).generation, 2);
  assert.deepEqual(loaded, ["1", "2", "3"]);
  // This project has no client modules.
  const client = { modules: new Map(), warnings: [] };
  assert.deepEqual(reports, [{ ok: true, generation: 2, client }]);
});

test("an import that never settles times out and a reload that keeps the project fails", {
  timeout: 60000,
}, async t => {
  let mode: "hang" | "same" | "load" = "hang";
  let current: Project | undefined;
  const { write, until, reports, load } = await host(
    t,
    {
      loadTimeoutMs: 300,
      async load(key) {
        if (mode === "hang") return new Promise<Project>(() => {});
        if (mode === "same" && current) return current;
        current = await load(key);
        return current;
      },
    },
    skipCompile,
  );
  write("simwren.ts", revision("2"));
  const hung = await until(status => !status.building && !status.build.ok);
  assert.equal(hung.generation, 1);
  assert.equal(hung.build.ok, false);
  assert.match(hung.build.reason ?? "", /did not finish loading within 0\.3 s/);
  assert.match(hung.build.nextStep ?? "", /top-level await/);
  mode = "load";
  write("simwren.ts", revision("3"));
  await until(status => status.generation === 2);
  mode = "same";
  write("simwren.ts", revision("4"));
  const same = await until(status => !status.building && !status.build.ok);
  assert.equal(same.generation, 2);
  assert.match(same.build.reason ?? "", /same project/);
  assert(reports.some(event => !event.ok && /same project/.test(event.reason)));
});

test("a new source file whose event is lost still gets one build", { timeout: 30000 }, async t => {
  // The second check comes two seconds after the start.
  const second = holdTimers(t, 2000);
  fakeWatcher(t);
  const { write, until, settle } = await host(t, {}, project => {
    skipCompile(project);
    project.write("notes.ts", "export {};");
  });
  write("extra.ts", "export const value = 1;");
  const found = await until(status => !status.building && status.attempt === 2);
  assert.deepEqual(found.changed, ["extra.ts"]);
  assert.equal(second.waiting(), 1);
  second.run();
  assert.equal((await settle()).attempt, 2);
});

test("a newly discovered dependency can invalidate the import before its file event", {
  timeout: 30000,
}, async t => {
  let first = true;
  const { load, write, until, reports } = await host(
    t,
    {
      async load(key) {
        const candidate = await load(key);
        if (first) {
          first = false;
          // The watcher cannot deliver this event before the import promise resolves.
          write("extra.ts", "export const value: number = 'broken';");
        }
        return candidate;
      },
    },
    checkNumbers,
  );
  write("extra.ts", "export const value = 1;");
  await until(status => !status.building && !status.build.ok);
  assert(!reports.some(event => event.ok));
});

test("a new input that is corrected during a failing build gets another build, also after a failure", {
  timeout: 60000,
}, async t => {
  const event = fakeWatcher(t);
  const { write, until, file, settle } = await host(t, {}, project => {
    mkdirSync(project.file("levels"));
    for (const name of ["one", "two", "three"]) project.write(`levels/${name}.json`, "wrong");
    // This compiler reads the level that simwren.ts names, then waits for its correction.
    useCompiler(
      project,
      `
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      import { resolve } from "node:path";
      const [level] = /levels\\/\\w+\\.json/.exec(readFileSync("simwren.ts", "utf8")) ?? [];
      const right = !level || readFileSync(level, "utf8") === "right";
      for (const name of ["client", "game", "simwren"]) {
        console.log(resolve(name + ".ts"));
        if (right) console.log("TSFILE: " + resolve("dist", name + ".js"));
      }
      if (level) console.log(resolve(level));
      if (!right) {
        writeFileSync(".read", level);
        for (let n = 0; n < 500 && !existsSync(".corrected"); n++) await new Promise(resolve => setTimeout(resolve, 10));
        console.log("simwren.ts(1,1): error TS1: Wrong level.");
        process.exitCode = 1;
      }
    `,
    );
  });
  async function correctDuringBuild(level: string) {
    for (const name of [".read", ".corrected"]) rmSync(file(name), { force: true });
    write("simwren.ts", `${revision(level)}\n// levels/${level}.json`);
    event("change", "simwren.ts");
    while (!existsSync(file(".read"))) await delay(10, undefined, { signal: t.signal });
    write(`levels/${level}.json`, "right");
    // Linux reports a write in place as "change".
    event("change", `levels/${level}.json`);
    write(".corrected", "");
  }
  // The build before this one worked.
  await correctDuringBuild("one");
  await until(status => status.generation === 2);
  assert.equal((await settle()).build.ok, true);
  // Now the build before it failed. It did not read the next level.
  write(".corrected", "");
  write("simwren.ts", `${revision("bad")}\n// levels/three.json`);
  event("change", "simwren.ts");
  await until(status => !status.building && !status.build.ok);
  await correctDuringBuild("two");
  await until(status => status.generation === 3);
});
