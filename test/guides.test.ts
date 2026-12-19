import assert from "node:assert/strict";
import { globSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  benchmarkFiles,
  checkCommands,
  checkInstallGuides,
  commandGroup,
  copyMedia,
  devExecutable,
  starterCommand,
} from "./guide-cli.ts";
import { guideFixture } from "./guide-fixture.ts";
import { checkSdk } from "./guide-sdk.ts";
import { checkLinks, inventory, scan } from "./guides.ts";

test("SDK examples use the packed SDK", async t => {
  const blocks = inventory();
  const directory = guideFixture(t, true);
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
  // Run each example once. The package must contain the same reference text and code.
  const packed = join(directory, "node_modules/simwren");
  for (const file of ["docs/reference.md", ...globSync("docs/sdk-*.md")]) {
    assert.equal(readFileSync(join(packed, file), "utf8"), readFileSync(file, "utf8"), file);
  }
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
  await checkCommands(directory, blocks, "sdk");
  checkSdk(directory, blocks);
});

test("each guide command group has one test file", () => {
  const groups = new Set(
    inventory()
      .filter(block => block.language === "sh")
      .map(commandGroup),
  );
  groups.delete("sdk"); // This file runs the SDK commands.
  const files = globSync("test/guides-*.test.ts");
  assert.deepEqual(files.sort(), [...groups].map(group => `test/guides-${group}.test.ts`).sort());
  for (const group of groups) {
    const source = readFileSync(`test/guides-${group}.test.ts`, "utf8");
    assert(source.includes(`testCommands("${group}")`), group);
  }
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

test("original reference anchors still lead to the corresponding guide sections", () => {
  const file = "docs/reference.md";
  const page = scan(file, readFileSync(file, "utf8"));
  const anchors = `
    try-seed-dash try-tide-call try-beam-yard construction-rules
    try-lantern-yard try-wildwood try-echo-valley try-terrain-studio
    try-studio try-burrow-run use-the-sdk inventory
    player-interest private-rooms self-host-a-game optional-3d-modules
    character-movement terrain-and-scene-entry studio-projects combat
    environment studio-levels studio-quests studio-player-panels
    custom-studio-rules blocks-platforms-and-triggers directional-sound models-and-cameras
    local-camera-direction browser-ui levels-and-scenes game-assets
    music-and-sound-effects create-a-standalone-game solo-game-templates run-a-trusted-game-project
    explore-a-level agent-workflow local-cli structure
    scope further-reading
  `
    .trim()
    .split(/\s+/);
  for (const anchor of anchors) {
    assert(page.headings.has(anchor), anchor);
    if (anchor !== "use-the-sdk") {
      const target = page.headingLinks.get(anchor);
      assert(target?.startsWith("sdk-") && target.endsWith("#" + anchor), anchor);
    }
  }
});
