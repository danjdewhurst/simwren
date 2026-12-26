import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs, { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { maxStaleBuilds } from "../src/dev.ts";
import type { Project } from "../src/project.ts";
import { config, entry, game } from "./project-fixture.ts";
import { host, revision, skipCompile, useCompiler } from "./watch-fixture.ts";

const checkout = process.cwd();

test("a build that its own tools keep changing stops after a few attempts and says so", {
  timeout: 60000,
}, async t => {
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
  await until(status => !status.building && status.attempt > stuck.attempt);
  await delay(1500);
  const quiet = await settle();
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
  const { write, until, loaded, watch } = await host(t, {
    compiled() {
      // The editor saves a type error after tsc read the earlier source.
      if (saved) return;
      saved = true;
      write("simwren.ts", `const unchecked: number = "x";\n${revision("unchecked")}`);
    },
  });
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
  fakeWatcher(t);
  const { write, until, settle } = await host(t, {}, project => {
    skipCompile(project);
    project.write("notes.ts", "export {};");
  });
  write("extra.ts", "export const value = 1;");
  const found = await until(status => !status.building && status.attempt === 2);
  assert.deepEqual(found.changed, ["extra.ts"]);
  // The second check comes two seconds after the start.
  await delay(2200);
  assert.equal((await settle()).attempt, 2);
});

test("a newly discovered dependency can invalidate the import before its file event", {
  timeout: 30000,
}, async t => {
  let first = true;
  const { load, write, until, reports } = await host(t, {
    async load(key) {
      const candidate = await load(key);
      if (first) {
        first = false;
        // The watcher cannot deliver this event before the import promise resolves.
        write("extra.ts", "export const value: number = 'broken';");
      }
      return candidate;
    },
  });
  write("extra.ts", "export const value = 1;");
  await until(status => !status.building && !status.build.ok);
  assert(!reports.some(event => event.ok));
});

test("after a failed build, the missing module or config file rebuilds when it appears", {
  timeout: 60000,
}, async t => {
  const { write, until, loaded } = await host(t, {}, ({ write, file }) => {
    mkdirSync(file("levels"));
    mkdirSync(file("config"));
    write("config/base.json", JSON.stringify({ compilerOptions: { resolveJsonModule: true } }));
    write("tsconfig.json", JSON.stringify({ ...config, extends: "./config/base.json" }));
  });
  // The import names a level file that does not exist yet.
  write(
    "simwren.ts",
    `import level from "./levels/two.json" with { type: "json" };\n${entry.replace('rulesRevision: "1"', "rulesRevision: level.name")}`,
  );
  const failed = await until(status => !status.building && !status.build.ok);
  assert.match(failed.build.message ?? "", /^TS2307:/);
  write("levels/two.json", '{"name":"two"}');
  const fixed = await until(status => status.generation === 2);
  assert.deepEqual(fixed.changed, ["levels/two.json"]);
  assert.equal(loaded.at(-1), "two");

  // A config that tsconfig.json extends is a build input too.
  write("config/base.json", JSON.stringify({ compilerOptions: { resolveJsonModule: true, noSuch: 1 } }));
  const extended = await until(status => !status.building && !status.build.ok);
  assert.deepEqual(extended.changed, ["config/base.json"]);
  write("config/base.json", JSON.stringify({ compilerOptions: { resolveJsonModule: true } }));
  await until(status => status.generation === 3);
});

test("a missing module that appears while its build fails starts another build", {
  timeout: 60000,
}, async t => {
  const { write, until, loaded, file, reports } = await host(t, {}, ({ write, file }) => {
    mkdirSync(file("levels"));
    write(
      "tsconfig.json",
      JSON.stringify({ ...config, compilerOptions: { ...config.compilerOptions, resolveJsonModule: true } }),
    );
  });
  // The author saves the level after tsc looked for it. The event arrives before the build fails.
  useCompiler(
    { file, write },
    `
    import { spawnSync } from "node:child_process";
    import { existsSync, writeFileSync } from "node:fs";
    const result = spawnSync(process.execPath, [${JSON.stringify(resolve(checkout, "node_modules/typescript/bin/tsc"))}, ...process.argv.slice(2)], { stdio: "inherit" });
    if (!existsSync("levels/two.json")) {
      writeFileSync("levels/two.json", '{"name":"two"}');
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    process.exitCode = result.status;
  `,
  );
  write(
    "simwren.ts",
    `import level from "./levels/two.json" with { type: "json" };\n${entry.replace('rulesRevision: "1"', "rulesRevision: level.name")}`,
  );
  await until(status => status.generation === 2);
  assert.equal(loaded.at(-1), "two");
  assert(reports.every(event => event.ok));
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

test("an edit of a TypeScript module behind a directory link rebuilds", { timeout: 60000 }, async t => {
  const { write, until } = await host(t, {}, project => {
    project.write("tsconfig.json", JSON.stringify({ ...config, include: ["*.ts"] }));
    mkdirSync(project.file("shared"));
    project.write("shared/bonus.ts", "export const bonus = 1;");
    symlinkSync("shared", project.file("rules"), "junction");
  });
  write("simwren.ts", `import { bonus } from "./rules/bonus.ts";\nvoid bonus;\n${entry}`);
  await until(status => status.generation === 2);
  // Wait for the checks that follow the start of the watcher.
  await delay(2100);
  write("shared/bonus.ts", "export const bonus = 2;");
  const linked = await until(status => status.generation === 3);
  assert(linked.changed.includes("shared/bonus.ts"), linked.changed.join());
  write("shared/bonus.ts", 'export const bonus: number = "x";');
  const failed = await until(status => !status.building && !status.build.ok);
  assert.equal(failed.build.file, "rules/bonus.ts");
});

test("an edit of a TypeScript file outside the build does not reset the match", {
  timeout: 60000,
}, async t => {
  const { write, until, settle } = await host(t, {}, project => {
    skipCompile(project);
    mkdirSync(project.file("tests"));
    project.write("tests/old.ts", "export {};");
  });
  // Wait for the checks that follow the start of the watcher.
  await delay(500);
  write("tests/old.ts", "export const value = 1;");
  assert.equal((await settle()).attempt, 1);
  // The compiler can include a new file, so the first save counts and later ones do not.
  write("tests/new.ts", "export {};");
  await until(status => status.generation === 2);
  write("tests/new.ts", "export const value = 1;");
  assert.equal((await settle()).attempt, 2);
  write("simwren.ts", revision("2"));
  await until(status => status.generation === 3);
});

test("a new JSON input gets a full checked build before import", { timeout: 30000 }, async t => {
  const { write, until, loaded, file } = await host(t, {}, ({ write }) => {
    write(
      "tsconfig.json",
      JSON.stringify({ ...config, compilerOptions: { ...config.compilerOptions, resolveJsonModule: true } }),
    );
    write("level.json", '{"name":"safe"}');
  });
  // Change the newly imported JSON after tsc reads it but before it reports its file list.
  useCompiler(
    { file, write },
    `
    import { spawnSync } from "node:child_process";
    import { existsSync, writeFileSync } from "node:fs";
    const result = spawnSync(process.execPath, [${JSON.stringify(resolve(checkout, "node_modules/typescript/bin/tsc"))}, ...process.argv.slice(2)], { stdio: "inherit" });
    if (!existsSync("updated")) {
      writeFileSync("updated", "");
      writeFileSync("level.json", '{"name":42}');
    }
    process.exitCode = result.status;
  `,
  );
  write(
    "simwren.ts",
    `import level from "./level.json" with { type: "json" };\n${entry.replace('rulesRevision: "1"', "rulesRevision: level.name")}`,
  );
  const result = await until(status => !status.building && status.attempt > 1);
  assert.equal(result.build.ok, false);
  assert.equal(result.build.code, "build");
  assert.deepEqual(loaded, ["1"]);
});

test("a declared asset rebuilds through a directory link and with other letter case", {
  timeout: 60000,
}, async t => {
  const { write, file, until, watch, cwd } = await host(t, {}, project => {
    skipCompile(project);
    mkdirSync(project.file("media"));
    symlinkSync("media", project.file("art"), "junction");
    project.write("media/hero.png", "first");
    project.write(
      "assets.json",
      JSON.stringify({ version: 1, assets: [{ name: "hero", type: "image", file: "art/hero.png" }] }),
    );
  });
  const hero = async () => (await fetch(`http://127.0.0.1:${watch.port}/assets/hero`)).text();
  write("media/hero.png", "second");
  const linked = await until(status => status.generation === 2);
  assert(linked.changed.includes("media/hero.png"), linked.changed.join());
  assert.equal(await hero(), "second");
  // A case-sensitive disk has no such file.
  if (!existsSync(join(cwd, "MEDIA"))) return;
  write(
    "assets.json",
    JSON.stringify({ version: 1, assets: [{ name: "hero", type: "image", file: "media/Hero.png" }] }),
  );
  await until(status => status.generation === 3);
  write("media/hero.png", "third");
  await until(status => status.generation === 4);
  assert.equal(await hero(), "third");
  assert(existsSync(file("media/hero.png")));
});

test("a changed, deleted or newly declared asset rebuilds and the room serves its new bytes", {
  timeout: 60000,
}, async t => {
  const list = (...files: string[]) =>
    JSON.stringify({
      version: 1,
      assets: files.map(file => ({ name: file.slice(4, -4), type: "image", file })),
    });
  const { write, file, until, watch } = await host(t, {}, project => {
    skipCompile(project);
    mkdirSync(project.file("art"));
    project.write("art/hero.png", "first");
    project.write("assets.json", list("art/hero.png"));
  });
  const asset = async (name: string) => (await fetch(`http://127.0.0.1:${watch.port}/assets/${name}`)).text();
  assert.equal(await asset("hero"), "first");
  write("art/hero.png", "second");
  const changed = await until(status => status.generation === 2);
  assert.deepEqual(changed.changed, ["art/hero.png"]);
  assert.equal(await asset("hero"), "second");

  // The new list also declares a second file.
  write("art/boss.png", "boss");
  write("assets.json", list("art/hero.png", "art/boss.png"));
  rmSync(file("art/hero.png"));
  const missing = await until(status => !status.building && !status.build.ok);
  assert.equal(missing.build.code, "assets");
  assert.match(missing.build.reason ?? "", /Missing file art\/hero\.png/);
  assert.match(missing.build.nextStep ?? "", /Add the file or correct its path in assets\.json/);
  assert.equal(await asset("hero"), "second");
  write("art/hero.png", "third");
  await until(status => status.generation === 3);
  assert.equal(await asset("hero"), "third");

  assert.equal(await asset("boss"), "boss");
  // A file that a new list declares rebuilds from then on.
  write("art/boss.png", "boss two");
  await until(status => status.generation === 4);
  assert.equal(await asset("boss"), "boss two");
});
