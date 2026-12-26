import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { config, entry } from "./project-fixture.ts";
import { holdTimers, host, revision, skipCompile, useCompiler } from "./watch-fixture.ts";

/** The host compares its inputs this long after the watcher starts. */
const startChecks = [200, 2000];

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
  const { write, until, loaded, reports } = await host(t, {}, project => {
    mkdirSync(project.file("levels"));
    // The author saves the level after the compiler looked for it. The event arrives before the build fails.
    useCompiler(
      project,
      `
      import { existsSync, writeFileSync } from "node:fs";
      import { resolve } from "node:path";
      const found = existsSync("levels/two.json");
      for (const name of ["client", "game", "simwren"]) {
        console.log(resolve(name + ".ts"));
        if (found) console.log("TSFILE: " + resolve("dist", name + ".js"));
      }
      if (found) console.log(resolve("levels/two.json"));
      else {
        writeFileSync("levels/two.json", '{"name":"two"}');
        await new Promise(resolve => setTimeout(resolve, 300));
        console.log("simwren.ts(1,19): error TS2307: Cannot find module './levels/two.json'.");
        process.exitCode = 1;
      }
    `,
    );
  });
  write(
    "simwren.ts",
    `import level from "./levels/two.json" with { type: "json" };\n${entry.replace('rulesRevision: "1"', "rulesRevision: level.name")}`,
  );
  await until(status => status.generation === 2);
  assert.equal(loaded.at(-1), "two");
  assert(reports.every(event => event.ok));
});

test("an edit of a TypeScript module behind a directory link rebuilds", { timeout: 60000 }, async t => {
  // Without the checks that follow the start, only the watcher can find an edit.
  holdTimers(t, ...startChecks);
  const { write, until } = await host(t, {}, project => {
    project.write("tsconfig.json", JSON.stringify({ ...config, include: ["*.ts"] }));
    mkdirSync(project.file("shared"));
    project.write("shared/bonus.ts", "export const bonus = 1;");
    symlinkSync("shared", project.file("rules"), "junction");
  });
  write("simwren.ts", `import { bonus } from "./rules/bonus.ts";\nvoid bonus;\n${entry}`);
  await until(status => status.generation === 2);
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
  // Without the checks that follow the start, only the watcher can find an edit.
  holdTimers(t, ...startChecks);
  const { write, until, settle } = await host(t, {}, project => {
    skipCompile(project);
    mkdirSync(project.file("tests"));
    project.write("tests/old.ts", "export {};");
  });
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
  const { write, until, loaded } = await host(t, {}, project => {
    project.write("level.json", '{"name":"safe"}');
    // The JSON changes after the compiler reads it but before it reports its file list.
    useCompiler(
      project,
      `
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      import { resolve } from "node:path";
      const safe = readFileSync("level.json", "utf8") === '{"name":"safe"}';
      if (!existsSync("updated")) {
        writeFileSync("updated", "");
        writeFileSync("level.json", '{"name":42}');
      }
      for (const name of ["client", "game", "simwren"]) {
        console.log(resolve(name + ".ts"));
        if (safe) console.log("TSFILE: " + resolve("dist", name + ".js"));
      }
      console.log(resolve("level.json"));
      if (!safe) {
        console.log("simwren.ts(3,3): error TS2322: Type 'number' is not assignable to type 'string'.");
        process.exitCode = 1;
      }
    `,
    );
  });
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
