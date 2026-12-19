import assert from "node:assert/strict";
import test from "node:test";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync, symlinkSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { inventory, scan, checkLinks } from "./guides.ts";
import { checkSdk } from "./guide-sdk.ts";
import {
  checkInstallGuides,
  checkCommands,
  copyMedia,
  benchmarkFiles,
  starterCommand,
  devExecutable,
} from "./guide-cli.ts";
import { npm } from "./guide-npm.ts";

test("guide examples use the packed SDK or a clean checkout fixture", async t => {
  const blocks = inventory();
  const directory = mkdtempSync(join(tmpdir(), "simwren-guides-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifest = JSON.parse(npm(process.cwd(), "pack", "--pack-destination", directory, "--json"))[0];
  writeFileSync(join(directory, "package.json"), JSON.stringify({ private: true, type: "module" }));
  npm(
    directory,
    "install",
    join(directory, manifest.filename),
    ...[
      "three",
      "@types/three",
      ...Object.keys(JSON.parse(readFileSync("package.json", "utf8")).dependencies),
    ].map(name => resolve("node_modules", name)),
  );
  assert.throws(
    () =>
      checkSdk(directory, [
        { source: "broken", language: "ts", kind: "sdk", code: 'import { missingGame } from "simwren";' },
      ]),
    /missingGame/,
  );
  assert.throws(
    () =>
      checkSdk(directory, [
        {
          source: "missing-js",
          language: "ts",
          kind: "project",
          code: 'import { game } from "./game.js"; game.initial();',
        },
      ]),
    /ERR_MODULE_NOT_FOUND[\s\S]*game\.js/,
  );
  const index = scan(
    "docs/examples.md",
    readFileSync(join(directory, "node_modules/simwren/docs/examples.md"), "utf8"),
  );
  assert(
    index.snippets.some(
      block =>
        block.kind === "create" &&
        block.code.includes("playtest") &&
        block.code.includes("replay") &&
        block.code.includes("npm run dev"),
    ),
  );
  await checkCommands(directory, blocks);
  checkSdk(directory, blocks);
});

test("new fences require a classification, also in lists", () => {
  assert.throws(() => scan("guide.md", "- Example\n\n  ~~~ts\n  throw Error()\n  ~~~"), /valid guide marker/);
  assert.throws(
    () => scan("guide.md", "<!-- guide: output -->\n```sh\nnpm publish\n```"),
    /valid guide marker/,
  );
});

test("guide links must resolve to real files and headings", () => {
  for (const link of ["missing.md", "README.md#absent-heading"]) {
    const file = "guide.md";
    const page = scan(file, "[example](" + link + ")");
    assert.throws(() => checkLinks(new Map([[file, page]])), /broken link/);
  }
});

test("guide commands reject unsafe copies, extra npm options and stale scripts or globs", t => {
  const root = mkdtempSync(join(tmpdir(), "guide-guards-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(resolve("examples"), join(root, "linked"));
  const copy = "cp examples/assets/assets.json examples/assets/client.ts examples/assets/index.html ";
  for (const dest of ["examples/audio/", "../linked/"]) {
    assert.throws(() => copyMedia(root, join(root, "repo"), copy + dest), assert.AssertionError);
  }
  assert(!starterCommand("npm run check --offline=false"));
  assert(!starterCommand("npm run playtest-other"));
  assert.throws(() => benchmarkFiles(process.cwd(), "docs/benchmark/absent/*.test.mjs"), /absent/);
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: {} }));
  assert.throws(() => devExecutable(root), assert.AssertionError);
});

test("the offline archive cannot mask a stale SDK or MCP installation command", () => {
  assert.doesNotMatch(readFileSync("docs/reference.md", "utf8"), /simwren-\d+\.\d+\.\d+[^\s`]*\.tgz/);
  const installs = inventory().filter(block => block.kind === "install");
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  checkInstallGuides(installs, version);
  for (const block of installs) {
    for (const code of [
      "npm install simwren",
      "npm install --save-exact simwren@0.1.0",
      "npm install --save-exact simwren@next",
    ]) {
      const stale = installs.map(item => (item === block ? { ...item, code } : item));
      assert.throws(() => checkInstallGuides(stale, version), assert.AssertionError);
    }
  }
});
