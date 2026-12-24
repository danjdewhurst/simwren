import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { projectModules, runtimeFiles } from "../deploy/stage.ts";
import { client, entry, fixture, game } from "./project-fixture.ts";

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

/** Split the rules of the packed consumer game over a second, a nested and a cyclic module. */
function splitGame(t: TestContext) {
  const project = fixture(t);
  const { file, write } = project;
  mkdirSync(file("rules"));
  write("simwren.ts", `import { ready } from "./bot.ts";\nif (!ready()) throw new Error("bot");\n${entry}`);
  write(
    "game.ts",
    `import { cards } from "./rules/deck.ts";\n${game}\nif (cards() !== 3) throw new Error();`,
  );
  write(
    "bot.ts",
    'import { isIP } from "node:net";\nimport { physicsUnit } from "simwren/physics";\nexport const ready = () => physicsUnit > 0 && isIP("::1") === 6;',
  );
  write("rules/deck.ts", 'export { cards } from "../cards.ts";\nexport const size = 3;');
  write("cards.ts", 'import { size } from "./rules/deck.ts";\nexport const cards = () => size;');
  write("client.ts", `import { cards } from "./rules/deck.ts";\n${client}\nvoid cards;`);
  write("notes.ts", 'export const secret = "do not copy";');
  return project;
}

test("deploy stages every module of a split game, and the image entry serves only those of the client", {
  timeout: 60_000,
}, async t => {
  const { cwd, file } = splitGame(t);
  // npm adds the licence to every package without an entry in the allowlist.
  cpSync("LICENSE", file("node_modules/simwren/LICENSE"));
  const sdk = pathToFileURL(file("node_modules/simwren/dist/")).href;
  const stage = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { compileProject } from "${sdk}src/cli/project.js";
       import { projectModules, stageProject } from "${sdk}deploy/stage.js";
       const build = await compileProject();
       const { modules } = await projectModules(build.emitted);
       await stageProject("scratch", modules, build.client);`,
    ],
    { cwd, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(stage.status, 0, stage.stderr);
  // A copy outside the project keeps Node from finding the project's own files and packages.
  const outside = mkdtempSync(join(tmpdir(), "simwren image "));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const app = join(outside, "app");
  cpSync(file("scratch/context/app"), app, { recursive: true });
  const live = join(app, "dist/live");
  const staged = readdirSync(live, { recursive: true, encoding: "utf8" }).map(name =>
    name.replaceAll("\\", "/"),
  );
  const rules = ["bot.js", "cards.js", "game.js", "rules/deck.js", "simwren.js"];
  assert.deepEqual(staged.sort(), [...rules, "client.js", "index.html", "rules"].sort());

  const load = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'const { default: project } = await import("./dist/live/simwren.js"); console.log(project.gameId);',
    ],
    { cwd: app, encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(load.status, 0, load.stderr);
  assert.match(load.stdout, /^consumer$/m);

  // The control channel of the image needs a Linux abstract socket.
  if (process.platform !== "linux") return;
  // Start the real image entry point. Give it a free loopback port and its own control address.
  const preload = join(outside, "listen.mjs");
  writeFileSync(
    preload,
    `import { Server } from "node:net";
     const listen = Server.prototype.listen;
     Server.prototype.listen = function (target, ...rest) {
       if (typeof target === "string") return listen.call(this, target + "-" + process.pid, ...rest);
       if (target !== 8080) return listen.call(this, target, ...rest);
       this.once("listening", () => console.log(JSON.stringify({ bound: this.address().port })));
       return listen.call(this, 0, "127.0.0.1");
     };`,
  );
  const child = spawn(process.execPath, ["--import", pathToFileURL(preload).href, "dist/deploy/project.js"], {
    cwd: app,
    env: { ...process.env, SIMWREN_GAME: "project", SIMWREN_MAX_ROOMS: "1", SIMWREN_ORIGIN: undefined },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGKILL"));
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => (errors += text));
  let port = 0;
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith('{"bound"')) port = JSON.parse(line).bound;
    if (line.includes('"ready"')) break;
  }
  assert(port, errors);
  const status = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${port}/${path}`);
    await response.arrayBuffer();
    return response.status;
  };
  assert.equal(await status(""), 200);
  assert.equal(await status("client.js"), 200);
  // The page needs these two. The rules, the bot and simwren.js stay on the server.
  const browser = ["cards.js", "rules/deck.js"];
  assert.deepEqual(
    readdirSync(join(app, "dist/browser"), { recursive: true, encoding: "utf8" })
      .map(name => name.replaceAll("\\", "/"))
      .sort(),
    [...browser, "rules"].sort(),
  );
  assert.equal(await status("simwren-physics.js"), 200);
  for (const name of rules) {
    assert.equal(await status(name), browser.includes(name) ? 200 : 404, name);
    assert.equal(await status(`dist/browser/${name}`), 404, name);
    assert.equal(await status(`dist/live/${name}`), 404, name);
  }
  const closed = once(child, "close");
  child.kill("SIGTERM");
  assert.deepEqual(await closed, [0, null]);
});

test("deploy names an import that the image cannot contain before it needs Docker", {
  timeout: 60_000,
}, t => {
  const { cwd, bin, write } = splitGame(t);
  function deploy() {
    // A test must never start Docker, even if the import check regresses.
    const child = spawnSync(process.execPath, [bin, "deploy", "--json"], {
      cwd,
      env: { ...process.env, DOCKER_HOST: "tcp://example.invalid:2375", PATH: "" },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(child.status, 1, child.stderr);
    return JSON.parse(child.stdout);
  }
  assert.equal(deploy().code, "docker");
  write(
    "cards.ts",
    'import { WebSocketServer } from "ws";\nimport "typescript/unstable/ast";\nexport const cards = () => 3;\nvoid WebSocketServer;',
  );
  const { code, reason, nextStep } = deploy();
  assert.equal(code, "build", reason);
  assert.match(reason, /^dist\/cards\.js imports typescript\/unstable\/ast\./);
  assert(nextStep);
});

/** Run the import walk on a hand-written dist folder. `extra` files exist, but this build did not emit them. */
async function walk(
  t: TestContext,
  files: Record<string, string>,
  { extra = {}, change }: { extra?: Record<string, string>; change?: () => void } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "simwren walk "));
  const home = process.cwd();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tree = {
    "simwren.js": 'import "./game.js";',
    "game.js": "",
    "client.js": 'import "./ui.js";',
    ...files,
  };
  for (const [name, text] of Object.entries({ ...tree, ...extra })) {
    mkdirSync(dirname(join(directory, "dist", name)), { recursive: true });
    writeFileSync(join(directory, "dist", name), text);
  }
  process.chdir(directory);
  try {
    change?.();
    return await projectModules(Object.keys(tree).map(name => join("dist", name)));
  } finally {
    process.chdir(home);
  }
}

test("the project walk stages only modules that the server rules reach", async t => {
  const result = await walk(
    t,
    {
      "game.js": [
        'import { a } from "./a.js";',
        'import { readFile } from "fs/promises";',
        'import "ws";',
        '// import "./comment.js";',
        'const later = () => import("./unused.js");',
        'const tools = () => import("three");',
      ].join("\n"),
      "a.js": 'export * from "./deep/b.mjs";',
      "deep/b.mjs": 'import "../a.js";',
      "ui.js": "",
      "unused.js": "",
      "game.d.ts": "",
      "data.json": "{}",
    },
    { extra: { "stale.js": "" } },
  );
  assert(result.ok);
  assert.deepEqual([...result.modules.keys()].sort(), ["a.js", "deep/b.mjs", "game.js", "simwren.js"]);
  assert.equal(Buffer.from(result.modules.get("deep/b.mjs") ?? []).toString(), 'import "../a.js";');
});

test("the project walk reads import statements exactly", async t => {
  const result = await walk(t, {
    "game.js": [
      "\uFEFFconst text = `",
      'import "./notes.js";',
      "`;",
      'const help = \'import("three") or import "three"\';',
      'const glob = "/*";',
      "import { é, // it's here",
      '  b } from "./names.js";',
      'export { "a-b" as c } from "./quoted.js"; // */',
      `import "./player's.js"; import './\\u0061.js';`,
    ].join("\r\n"),
    "names.js": "",
    "quoted.js": "",
    "player's.js": "",
    "a.js": 'throw new Error("The check must not run a module.");',
    "notes.js": "",
  });
  assert(result.ok, JSON.stringify(result));
  assert.deepEqual([...result.modules.keys()].sort(), [
    "a.js",
    "game.js",
    "names.js",
    "player's.js",
    "quoted.js",
    "simwren.js",
  ]);
});

test("the project walk reports a module that Node.js cannot parse and a failed import check", async t => {
  const broken = await walk(t, { "game.js": 'import "./deck.js";', "deck.js": "const = 1;" });
  assert(!broken.ok);
  assert.equal(broken.code, "build");
  assert.match(broken.reason, /^Node\.js cannot parse dist\/deck\.js: /);
  const node = process.execPath;
  process.execPath = join(tmpdir(), "missing-node");
  try {
    const failed = await walk(t, {});
    assert(!failed.ok);
    assert.equal(failed.code, "build");
    assert.equal(failed.reason, "Cannot list the imports of dist/simwren.js, dist/game.js.");
  } finally {
    process.execPath = node;
  }
});

test("a preload that prints cannot break the import check", async t => {
  const previous = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = '--import "data:text/javascript,console.log(1)"';
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previous;
  });
  assert((await walk(t, {})).ok);
});

test("the project walk refuses an import that it cannot stage and names both sides", async t => {
  const extra = { "stale.js": "", "../outside.js": "", "../node_modules/kit/index.js": "" };
  const cases: [source: string, specifier: string][] = [
    ['import "three";', "three"],
    ['import "ws/lib/stream.js";', "ws/lib/stream.js"],
    ['import "simwren/dist/src/game.js";', "simwren/dist/src/game.js"],
    ['import "#rules";', "#rules"],
    ['import "/etc/rules.js";', "/etc/rules.js"],
    ['import "../../outside.js";', "../../outside.js"],
    ['import "../../node_modules/kit/index.js";', "../../node_modules/kit/index.js"],
    ['import "../stale.js";', "../stale.js"],
    ['import "../missing.js";', "../missing.js"],
    ['import data from "../data.json" with { type: "json" };', "../data.json"],
    ['import "../old.cjs";', "../old.cjs"],
    ['import "../other.js?fresh";', "../other.js?fresh"],
    // Node reads this URL as ../missing, not as the emitted ../other.js.
    ['import "../missing?x/../other.js";', "../missing?x/../other.js"],
    ['import "../missing#x/../other.js";', "../missing#x/../other.js"],
    ['import "../%6fther.js";', "../%6fther.js"],
  ];
  for (const [source, specifier] of cases) {
    const result = await walk(
      t,
      {
        "game.js": 'import "./rules/deck.js";',
        "rules/deck.js": source,
        "other.js": "",
        "old.cjs": "",
        "data.json": "{}",
      },
      { extra },
    );
    assert(!result.ok, source);
    assert.equal(result.code, "build");
    assert(result.reason.startsWith("dist/rules/deck.js "), result.reason);
    assert(result.reason.includes(` ${specifier}`), result.reason);
    assert(result.nextStep);
  }
});

test("the project walk refuses a symbolic link to a module or its folder", {
  skip: process.platform === "win32",
}, async t => {
  const files = { "game.js": 'import "./rules/deck.js";', "rules/deck.js": "// PRIVATE" };
  const changes: Record<string, () => void> = {
    file() {
      renameSync("dist/rules/deck.js", "secret.js");
      symlinkSync("../../secret.js", "dist/rules/deck.js");
    },
    "file inside dist"() {
      renameSync("dist/rules/deck.js", "dist/deck.js");
      symlinkSync("../deck.js", "dist/rules/deck.js");
    },
    folder() {
      renameSync("dist/rules", "rules");
      symlinkSync("../rules", "dist/rules");
    },
    directory() {
      rmSync("dist/rules/deck.js");
      mkdirSync("dist/rules/deck.js");
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    const result = await walk(t, files, { change });
    assert(!result.ok, name);
    assert.equal(
      result.reason,
      "dist/rules/deck.js is not a regular file inside dist. dist/game.js imports it as ./rules/deck.js.",
    );
  }
  const root = await walk(t, files, {
    change() {
      renameSync("dist/game.js", "game.js");
      symlinkSync("../game.js", "dist/game.js");
    },
  });
  assert(!root.ok);
  assert.match(root.reason, /^dist\/game\.js is not a regular file/);
  const dist = await walk(t, files, {
    change() {
      renameSync("dist", "build");
      symlinkSync("build", "dist");
    },
  });
  assert(!dist.ok);
  assert.match(dist.reason, /^dist\/simwren\.js is not a regular file/);
});
