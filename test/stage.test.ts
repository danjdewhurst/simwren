import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import test, { type TestContext } from "node:test";
import { runtimeFiles } from "../deploy/stage.ts";

test("deploy staging covers every public SDK module and its imports", async () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const files = await runtimeFiles(".");
  const entries = Object.values(manifest.exports as Record<string, { import: string } | string>)
    .filter(entry => typeof entry === "object")
    .map(entry => posix.normalize(entry.import));
  for (const entry of entries) assert(files.includes(entry), entry);
  // Update this list when a public module imports another file.
  assert.deepEqual(
    files.filter(file => !entries.includes(file)),
    [
      "dist/deploy/config.js",
      "dist/deploy/control.js",
      "dist/deploy/probe.js",
      "dist/deploy/project.js",
      "dist/deploy/runtime.js",
      "dist/src/client/lobby.js",
      "dist/src/gltf.js",
      "dist/src/level3d-core.js",
      "dist/src/rules3d.js",
      "dist/src/server.js",
      "dist/src/server/assets.js",
      "dist/src/server/chat.js",
      "dist/src/server/client-files.js",
      "dist/src/server/host.js",
      "dist/src/server/listen.js",
      "dist/src/server/match.js",
      "dist/src/server/persistent.js",
      "dist/src/server/pg-rooms.js",
      "dist/src/server/postgres.js",
      "dist/src/server/profiles.js",
      "dist/src/server/recovery.js",
      "dist/src/server/rooms.js",
      "dist/src/server/saves.js",
      "dist/src/server/sqlite-rooms.js",
      "dist/src/server/sqlite.js",
      "dist/src/server/world.js",
      "dist/src/testing/explore.js",
      "dist/src/testing/fuzz.js",
      "dist/src/testing/regression.js",
      "dist/src/testing/replay.js",
      "dist/src/testing/runner.js",
      "dist/src/testing/sweep.js",
      "dist/src/testing/timeline.js",
      "dist/src/testing/trace.js",
    ],
  );
  // The image copies these files from the installed package, so npm must ship each one.
  assert.deepEqual(
    files.filter(file => !manifest.files.includes(file)),
    [],
  );
  assert(
    !files.some(file =>
      /^dist\/deploy\/(?:cli|docker|verify|stage)\.js$|^dist\/src\/trace-file\.js$|\/cli\/|\/dev\.js$/.test(
        file,
      ),
    ),
  );
});

/** Write a small SDK tree with the image seeds and one public entry. Files override the empty defaults. */
function fakeSdk(t: TestContext, files: Record<string, string>, exports: unknown = defaultExports) {
  const sdk = mkdtempSync(join(tmpdir(), "simwren stage "));
  t.after(() => rmSync(sdk, { recursive: true, force: true }));
  const tree: Record<string, string> = {
    "package.json": JSON.stringify({ name: "simwren", type: "module", exports }),
    "dist/deploy/project.js": "",
    "dist/deploy/control.js": "",
    "dist/src/client/lobby.js": "",
    "dist/src/game.js": "",
    ...files,
  };
  for (const [file, text] of Object.entries(tree)) {
    mkdirSync(dirname(join(sdk, file)), { recursive: true });
    writeFileSync(join(sdk, file), text);
  }
  return sdk;
}
const defaultExports = { ".": { types: "./dist/src/game.d.ts", import: "./dist/src/game.js" } };
const stageError = (message: RegExp) => ({ name: "StageImportError", message });

test("deploy staging rejects a relative module reference that the import walk cannot follow", async t => {
  for (const reference of [
    'const extra = await import("./extra.js");',
    "const extra = await import('./extra.js');",
    'const worker = new URL("./extra.js", import.meta.url);',
    'const worker = import.meta.resolve("./extra.js");',
    'const worker = new URL("./extra.js", base);',
  ]) {
    const sdk = fakeSdk(t, { "dist/src/game.js": reference, "dist/src/extra.js": "" });
    await assert.rejects(
      runtimeFiles(sdk),
      stageError(/dist\/src\/game\.js .*dist\/src\/extra\.js/),
      reference,
    );
  }
  // A reference to a module that the walk stages anyway, to a file that is not a module, to a public entry by
  // package name, or inside a comment passes. A URL with another base must name a staged file name.
  const sdk = fakeSdk(t, {
    "dist/src/game.js": [
      'import "./level.js";',
      'const lobby = new URL("./client/lobby.js", import.meta.url);',
      'const served = new URL("./lobby.js", import.meta.resolve("simwren"));',
      '/** Load extras with `await import("./extra.js")`. */',
      '// const old = await import("./extra.js");',
    ].join("\n"),
    "dist/src/level.js": 'const self = await import("./level.js");\nconst game = await import("simwren");',
    "dist/src/client/lobby.js": 'const icon = new URL("./simwren.svg", import.meta.url);',
  });
  assert.deepEqual(await runtimeFiles(sdk), [
    "dist/deploy/control.js",
    "dist/deploy/project.js",
    "dist/src/client/lobby.js",
    "dist/src/game.js",
    "dist/src/level.js",
  ]);
});

test("deploy staging follows only import statements in either quote style", async t => {
  const sdk = fakeSdk(t, {
    "dist/src/game.js": [
      '// import { a } from "./missing.js";',
      "/* export * from './missing.js'; */",
      'const text = "import { b } from ./missing.js";',
      "import { single } from './single.js';",
      "export {",
      "  first,",
      "  second,",
      '} from "./multi.js";',
      "import './effect.js';",
      'import { readFile } from "node:fs/promises";',
      'import { WebSocket } from "ws";',
    ].join("\n"),
    "dist/src/single.js": "",
    "dist/src/multi.js": "",
    "dist/src/effect.js": "",
  });
  assert.deepEqual(await runtimeFiles(sdk), [
    "dist/deploy/control.js",
    "dist/deploy/project.js",
    "dist/src/client/lobby.js",
    "dist/src/effect.js",
    "dist/src/game.js",
    "dist/src/multi.js",
    "dist/src/single.js",
  ]);
});

test("deploy staging rejects a package import that the image does not contain", async t => {
  for (const statement of [
    'import { encodeQR } from "qr";',
    "export * from 'simwren/level';",
    'import "ws/lib/stream.js";',
  ]) {
    const sdk = fakeSdk(t, { "dist/deploy/control.js": statement });
    await assert.rejects(runtimeFiles(sdk), stageError(/dist\/deploy\/control\.js imports /), statement);
  }
  for (const reference of [
    'const { encodeQR } = await import("qr");',
    "const qr = import.meta.resolve('qr');",
    'const hidden = await import("simwren/physics");',
  ]) {
    const sdk = fakeSdk(t, { "dist/deploy/control.js": reference });
    await assert.rejects(runtimeFiles(sdk), stageError(/dist\/deploy\/control\.js refers to /), reference);
  }
});

test("deploy staging rejects a public entry that is not a compiled SDK module", async t => {
  for (const exports of [
    { "./physics": "./dist/src/game.js" },
    { "./physics": { default: "./dist/src/game.js" } },
    { "./physics": { import: "./dist/src/game.d.ts" } },
    { "./physics": { import: "./lib/physics.js" } },
    { "./physics": { import: "./dist/../lib/physics.js" } },
    { "./physics": { import: "./dist/live/game.js" } },
    "./dist/src/game.js",
  ]) {
    const sdk = fakeSdk(t, { "lib/physics.js": "", "dist/live/game.js": "" }, exports);
    await assert.rejects(runtimeFiles(sdk), stageError(/package\.json exports/), JSON.stringify(exports));
  }
  const sdk = fakeSdk(t, {}, { ...defaultExports, "./package.json": "./package.json", "./internal/*": null });
  assert((await runtimeFiles(sdk)).includes("dist/src/game.js"));
});
