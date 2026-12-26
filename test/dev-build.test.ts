import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";

import { projectCommands } from "../src/cli/project.ts";
import { buildProject } from "../src/dev.ts";
import { config, entry, linkedFixture as fixture, game } from "./project-fixture.ts";

test("check and dev refuse stale builds and keep compiler output off stdout", t => {
  const { run, write, file } = fixture(t);
  mkdirSync(file("dist"));
  write("dist/client.js", "stale");
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { ...config.compilerOptions, strict: false, noImplicitAny: false, noCheck: true },
    }),
  );
  write("client.ts", "export function fail(x) { return x; }");
  for (const command of [["check"], ["dev", "--port", "0"]]) {
    const { result, stderr } = run(command, 1);
    assert.equal(result.code, "build");
    assert.match(stderr, /client.ts.*TS7006/);
    assert.doesNotMatch(stderr, /project loaded/);
    assert.equal(readFileSync(file("dist/client.js"), "utf8"), "stale");
  }
});

test("a build names the source, output, file or compiler that it needs", async t => {
  const { write, file, cwd } = fixture(t);
  const start = process.cwd();
  process.chdir(cwd);
  t.after(() => process.chdir(start));
  async function refused() {
    const build = await buildProject();
    assert(!build.ok);
    assert.equal(build.code, "build");
    return build;
  }
  write("tsconfig.json", JSON.stringify({ ...config, exclude: ["client.ts"] }));
  assert.match((await refused()).reason, /client\.ts/);
  // The checked copies are in src, so the root sources stay unchecked.
  mkdirSync(file("src"));
  for (const name of ["client.ts", "game.ts", "simwren.ts"]) cpSync(file(name), file("src/" + name));
  write("simwren.ts", "const x:string=1;\n" + entry);
  write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { ...config.compilerOptions, rootDir: "src" }, include: ["src"] }),
  );
  await refused();
  write("simwren.ts", entry);
  write(
    "tsconfig.json",
    JSON.stringify({
      ...config,
      include: ["*.ts"],
      compilerOptions: { ...config.compilerOptions, noEmit: true },
    }),
  );
  assert.match((await refused()).reason, /dist\/client.js/);
  for (const name of ["client.ts", "game.ts", "simwren.ts", "index.html", "tsconfig.json", "package.json"]) {
    const original = readFileSync(file(name), "utf8");
    rmSync(file(name));
    assert((await refused()).reason.includes(name));
    write(name, original);
  }
  rmSync(file("node_modules/typescript"));
  assert.match((await refused()).nextStep, /typescript@7/);
});

test("check accepts a game directory entered through a link or in another letter case", t => {
  const { cwd, bin, write } = fixture(t);
  const link = `${cwd} link`;
  symlinkSync(cwd, link, "junction");
  t.after(() => rmSync(link, { force: true }));
  const other = join(dirname(cwd), basename(cwd).toUpperCase());
  const check = (directory: string) => {
    // A shell sets PWD to the path that the author typed.
    const child = spawnSync(process.execPath, [bin, "check", "--json"], {
      cwd: directory,
      env: { ...process.env, PWD: directory },
      encoding: "utf8",
      timeout: 45_000,
    });
    assert.ifError(child.error);
    return JSON.parse(child.stdout);
  };
  for (const directory of [link, ...(existsSync(other) ? [other] : [])]) {
    write("game.ts", game);
    assert.equal(check(directory).ok, true, directory);
    // Error positions stay relative to the game directory.
    write("game.ts", `${game}\nconst wrong: number = "text";\n`);
    assert.equal(check(directory).file, "game.ts", directory);
  }
});

test("dev refuses an invalid port and check takes none", async t => {
  const { run } = fixture(t);
  assert.match(run(["dev", "--help"]).result.help, /--bots.*--json/);
  assert.equal(run(["check", "--port=0"], 2).result.code, "usage");
  assert.equal(run(["dev", "--port=65536"], 2).result.code, "usage");
  const dev = projectCommands().find(({ name }) => name === "dev");
  assert(dev);
  for (const value of ["-1", "1.5", "0x80", "1e2"]) {
    const result = await dev.run({ argument: "", options: new Map([["port", value]]) });
    assert(!result.ok);
    assert.equal(result.code, "usage", value);
  }
});
