import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { command } from "./cli-process.ts";

function workspace(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "simwren starter "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("create needs one new directory and never follows or replaces an existing entry", t => {
  const root = workspace(t);
  const help = command(["create", "--help"]).help;
  assert.match(help, /^create DIRECTORY/);
  assert(command(["--help"]).help.includes(help));
  command(["create"], 2);
  command(["create", root, "extra"], 2);

  const directory = join(root, "empty");
  const file = join(root, "file");
  const link = join(root, "link");
  const dangling = join(root, "dangling");
  const missing = join(root, "missing");
  mkdirSync(directory);
  writeFileSync(file, "keep");
  symlinkSync(directory, link);
  symlinkSync(missing, dangling);
  for (const path of [directory, file, link, dangling, join(missing, "child")]) {
    assert.equal(command(["create", path], 1).code, "create");
  }
  assert.deepEqual(readdirSync(directory), []);
  assert.equal(readFileSync(file, "utf8"), "keep");
  assert(lstatSync(link).isSymbolicLink());
  assert(lstatSync(dangling).isSymbolicLink());
  assert(!existsSync(missing));
});

test("create cleans up a partial write and permits a retry", t => {
  const directory = join(workspace(t), "game");
  const fault = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const write = fs.writeFileSync;
    let writes = 0;
    fs.writeFileSync = (file, data) => {
      if (++writes !== 3) return write(file, data);
      write(file, data.slice(0, 10));
      throw new Error("disk full");
    };
    syncBuiltinESMExports();
  `;
  const args = ["create", directory];
  assert.equal(command(args, 1, fault).code, "create");
  assert(!existsSync(directory));
  assert.equal(command(args).directory, realpathSync(directory));
});

test("a fresh starter builds, runs, records, replays and creates another game offline", async t => {
  const root = workspace(t);
  const cwd = join(root, "first game");
  command(["create", cwd]);
  const read = (file: string) => readFileSync(join(cwd, file), "utf8");
  const manifest = JSON.parse(read("package.json"));
  assert.equal(manifest.type, "module");
  assert.equal(realpathSync(manifest.dependencies.simwren.slice("file:".length)), realpathSync("."));
  const options = { cwd, encoding: "utf8", timeout: 30000 } as const;
  // Use npm ci's local tools even when the registry cache is empty.
  const cli = process.env.npm_execpath;
  execFileSync(
    cli ? process.execPath : "npm",
    [
      ...(cli ? [cli] : []),
      "install",
      "--offline",
      "--no-save",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      resolve("node_modules/typescript"),
      resolve("node_modules/@types/node"),
    ],
    options,
  );
  execFileSync(join(cwd, "node_modules/.bin/tsc"), [], options);
  assert.match(read("dist/client.js"), /from "simwren\/client"/);
  assert.doesNotMatch(read("dist/client.js"), /game\.js/);
  assert.match(read("index.html"), /"simwren\/client":\s*"\/simwren-client\.js"/);
  assert.match(read("index.html"), /src="\/client\.js"/);

  const run = (...args: string[]) =>
    JSON.parse(execFileSync(join(cwd, "node_modules/.bin/simwren"), [...args, "--json"], options));
  const second = join(root, "second");
  assert.equal(run("create", second).directory, realpathSync(second));
  assert.equal(readFileSync(join(second, "game.ts"), "utf8"), read("game.ts"));
  assert.deepEqual(run("playtest", "--record", "match.json"), {
    ok: true,
    gameId: "last-light",
    repeatable: true,
    ticks: 7,
    report: { winner: 0 },
  });
  assert.equal(run("replay", "match.json").ticks, 7);
  assert.deepEqual(run("inspect", "match.json", "--tick", "1"), {
    ok: true,
    tick: 1,
    inputs: [2, null],
    expectedState: { lights: 9, turn: 1, winner: null },
  });

  const { game } = await import(pathToFileURL(join(cwd, "dist/game.js")).href);
  const start = Object.freeze(game.initial());
  assert.deepEqual(game.step(start, [null, null]), start);
  assert.equal(game.accepts(3), false);
  assert.equal(game.legal(start, 1, 1), false);
  assert.equal(game.legal(start, 0, "restart"), false);
  const last = { lights: 1, turn: 1, winner: null };
  assert.equal(game.legal(last, 1, 2), false);
  const end = game.step(last, [null, 1]);
  assert.equal(end.winner, 1);
  assert.equal(game.legal(end, 0, "restart"), true);
  assert.deepEqual(game.step(end, ["restart", null]), start);
});
