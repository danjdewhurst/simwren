import assert from "node:assert/strict";
import {
  globSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  benchmarkFiles,
  checkCommands,
  checkInstallGuides,
  checkSave,
  checkScripts,
  copyMedia,
  plan,
} from "./guide-cli.ts";
import { checkSdk } from "./guide-sdk.ts";
import { checkLinks, inventory, scan } from "./guides.ts";
import { copyPackage } from "./package-fixture.ts";
import { link } from "./starter-fixture.ts";

const blocks = inventory();

test("SDK examples and project commands use the packed SDK", async t => {
  const directory = copyPackage(t);
  link(directory, resolve("node_modules/three"), resolve("node_modules/@types/three"));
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
  checkInstallGuides(blocks, JSON.parse(readFileSync(join(packed, "package.json"), "utf8")).version);
  checkSave(directory, blocks);
  await checkCommands(directory, blocks, false);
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

test("a tracked file names each image in docs/assets", () => {
  const text = globSync(["*.md", "{docs,examples,templates,test}/**/*.{md,html,ts}"], {
    exclude: ["**/node_modules/**"],
  })
    .map(file => readFileSync(file, "utf8"))
    .join("\n");
  const unused = readdirSync("docs/assets").filter(name => !text.includes(name));
  assert.deepEqual(unused, [], "Link each image from a guide or report, or attach it to the pull request.");
});

test("guide commands reject unsafe copies and stale scripts or globs", t => {
  const root = mkdtempSync(join(tmpdir(), "guide-guards-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(resolve("examples"), join(root, "linked"));
  const copy = "cp examples/assets/assets.json examples/assets/client.ts examples/assets/index.html ";
  for (const dest of ["examples/audio/", "../linked/"]) {
    assert.throws(() => copyMedia(root, join(root, "repo"), copy + dest), assert.AssertionError);
  }
  assert.throws(() => benchmarkFiles(process.cwd(), "docs/benchmark/absent/*.test.mjs"), /absent/);
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: {} }));
  assert.throws(() => checkScripts(root), assert.AssertionError);
});

test("a guide block runs unless another block runs the same commands in the same order", () => {
  const block = (kind: string, code: string) => ({ kind, code });
  const long = block(
    "create",
    "npx simwren create one\ncd one\nnpm install\nnpm run check\nnpm run playtest\nnpm run dev",
  );
  const part = block("starter", "./node_modules/.bin/simwren check --json\nnpm run --silent dev -- --port 0");
  const kept = [
    block("starter", "npm run dev\nnpm run check"),
    block("starter", "npm run check -- --offline=false"),
    block("starter", "npm run playtest-other"),
    block("create", "npx simwren create two --layout responsive\ncd two\nnpm install\nnpm run check"),
  ];
  assert.deepEqual(
    plan([part, long, long, ...kept]).map(({ code }) => code),
    [long, ...kept].map(({ code }) => code),
  );
});

test("the offline archive cannot mask a stale SDK or MCP installation command", () => {
  assert.doesNotMatch(readFileSync("docs/reference.md", "utf8"), /simwren-\d+\.\d+\.\d+[^\s`]*\.tgz/);
  const installs = blocks.filter(block => block.kind === "install");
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
