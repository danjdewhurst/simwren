import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { runImage } from "../deploy/runtime.ts";
import { projectModules, runtimeFiles } from "../deploy/stage.ts";
import { capture, withEnv } from "./cli-process.ts";
import { peer } from "./room-peer.ts";
import { client, config, entry, fixture, game } from "./project-fixture.ts";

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
      "dist/src/balance-worker.js",
      "dist/src/client/lobby.js",
      "dist/src/gltf.js",
      "dist/src/level3d-core.js",
      "dist/src/limits.js",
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
      "dist/src/testing/clock.js",
      "dist/src/testing/explore.js",
      "dist/src/testing/fuzz.js",
      "dist/src/testing/regression.js",
      "dist/src/testing/replay.js",
      "dist/src/testing/runner.js",
      "dist/src/testing/sweep.js",
      "dist/src/testing/timeline.js",
      "dist/src/testing/trace.js",
      "dist/src/trig.js",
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
    "dist/src/balance-worker.js": "",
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
    "dist/src/balance-worker.js",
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
    "dist/src/balance-worker.js",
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

/** Compile without the type checks, for a test of the later steps. The first two tests of this game check its types. */
function emitOnly({ write, stubCompiler }: ReturnType<typeof fixture>) {
  const compilerOptions = { noCheck: true, noResolve: true, types: [], lib: ["es5"], rootDir: "." };
  write("emit.json", JSON.stringify({ extends: "./tsconfig.json", compilerOptions }));
  const args = [resolve("node_modules/typescript/bin/tsc"), "--project", "emit.json"];
  stubCompiler(
    `import { spawnSync } from "node:child_process";
const args = ${JSON.stringify([...args, "--listFiles", "--listEmittedFiles"])};
process.exitCode = spawnSync(process.execPath, args, { stdio: "inherit" }).status;`,
  );
}

/** The host settings of the test only, so a variable of the caller cannot open another address. */
function hostEnv(settings: Record<string, string>) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name === "PORT" || name.startsWith("SIMWREN_")) delete env[name];
  return { ...env, PORT: "0", ...settings };
}

/** Start a staged host on 127.0.0.1 and wait for its ready line. */
async function startHost(t: TestContext, args: string[], cwd: string, settings: Record<string, string>) {
  const child = spawn(process.execPath, args, {
    cwd,
    env: hostEnv(settings),
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGKILL"));
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => (errors += text));
  for await (const line of createInterface({ input: child.stdout })) {
    if (!line.includes('"ready"')) continue;
    // Keep reading, so that later events cannot fill the pipe.
    child.stdout.resume();
    const ready = JSON.parse(line);
    assert(ready.port > 0, line);
    return { child, ready, port: ready.port as number };
  }
  assert.fail(errors);
}

// A test must never start Docker, even if a check regresses.
const noEngine = { DOCKER_HOST: "tcp://example.invalid:2375", PATH: "" };

/** Run deploy with the modules of the installed SDK, in this process and in the project directory. */
async function installedDeploy(cwd: string, env: NodeJS.ProcessEnv) {
  const load = (name: string) => import(pathToFileURL(join(cwd, "node_modules/simwren/dist", name)).href);
  const { deployCommand }: typeof import("../deploy/cli.ts") = await load("deploy/cli.js");
  const { runCli }: typeof import("../src/cli/cli.ts") = await load("src/cli/cli.js");
  return async (args: string[]) => {
    const home = process.cwd();
    process.chdir(cwd);
    try {
      const command = () => runCli(["deploy", ...args, "--json"], [deployCommand("project")]);
      const output = await withEnv(env, () => capture(command));
      return { ...output, ...JSON.parse(output.stdout) };
    } finally {
      process.chdir(home);
    }
  };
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

  // Start the real image entry point on a free loopback port.
  const { child, port } = await startHost(t, ["dist/deploy/project.js"], app, {
    SIMWREN_GAME: "project",
    SIMWREN_MAX_ROOMS: "1",
  });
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
  // Windows ends the process at once and has no orderly stop.
  if (process.platform === "win32") return;
  const closed = once(child, "close");
  child.kill("SIGTERM");
  assert.deepEqual(await closed, [0, null]);
});

test("deploy --output writes a folder that hosts private matches with plain Node", {
  timeout: 90_000,
}, async t => {
  const { cwd, bin, file, write } = splitGame(t);
  cpSync("LICENSE", file("node_modules/simwren/LICENSE"));
  function output(...args: string[]) {
    // The empty PATH proves that this needs no Docker.
    const child = spawnSync(process.execPath, [bin, "deploy", ...args, "--json"], {
      cwd,
      env: { ...process.env, ...noEngine },
      encoding: "utf8",
      timeout: 30_000,
    });
    return { status: child.status, ...JSON.parse(child.stdout) };
  }
  const refuse = await installedDeploy(cwd, noEngine);
  for (const other of [
    "--port=0",
    "--max-rooms=2",
    "--origin=https://game.invalid",
    "--data=saves",
    `--image=sha256:${"a".repeat(64)}`,
  ]) {
    const { status, code, nextStep } = await refuse(["--output", "refused", other]);
    assert.deepEqual([status, code], [2, "usage"], other);
    assert.match(nextStep, /Use --output without other deployment options/);
  }

  // The compiler writes to dist, so a clean project must stay clean after this refusal.
  assert(!existsSync(file("dist")));
  for (const name of ["dist", "dist/", "./DIST", "dist/game"]) {
    const { status, code } = await refuse(["--output", name]);
    assert.deepEqual([status, code], [1, "output"], name);
    assert(!existsSync(file("dist")) && !existsSync(file("DIST")), name);
  }

  // Keep each existing path as it is, also an empty folder and a broken link.
  mkdirSync(file("full"));
  write("full/keep.txt", "mine");
  mkdirSync(file("empty"));
  write("text", "mine");
  symlinkSync(file("absent"), file("link"), "junction");
  for (const name of ["full", "empty", "text", "link", "absent/child"]) {
    const { status, code } = await refuse(["--output", name]);
    assert.deepEqual([status, code], [1, "output"], name);
  }
  assert.deepEqual(readdirSync(file("full")), ["keep.txt"]);
  assert.equal(readFileSync(file("full/keep.txt"), "utf8"), "mine");
  assert.deepEqual(readdirSync(file("empty")), []);
  assert.equal(readFileSync(file("text"), "utf8"), "mine");
  assert.equal(readlinkSync(file("link")).replace(/[\\/]$/, ""), file("absent"));
  assert(!existsSync(file("refused")) && !existsSync(file("absent")));

  // The compile can also create another path. The command then refuses it and keeps the files.
  write(
    "tsconfig.json",
    JSON.stringify({
      ...config,
      compilerOptions: { ...config.compilerOptions, declaration: true, declarationDir: "types" },
    }),
  );
  assert.equal(output("--output", "types").code, "output");
  assert(existsSync(file("types/game.d.ts")) && !existsSync(file("types/app")));
  write("tsconfig.json", JSON.stringify(config));

  // A strict umask must reach the folder but not break it.
  const umask = process.umask(0o077);
  const result = output("--output", "my game");
  process.umask(umask);
  assert.equal(result.status, 0, result.reason);
  assert.equal(result.directory, join(realpathSync(cwd), "my game"));
  assert(result.nextStep.includes("start.mjs"));
  assert(!readdirSync(cwd).some(name => name.startsWith(".simwren-output-")));
  assert.deepEqual(readdirSync(result.directory).sort(), [".dockerignore", "Dockerfile", "app"]);
  if (process.platform !== "win32")
    assert.equal(statSync(join(result.directory, "app/data")).mode & 0o777, 0o700);
  if (process.platform !== "win32") {
    const modes = () =>
      ["", "Dockerfile", "app", "app/start.mjs", "app/dist/live/game.js", "app/data"].map(name =>
        (statSync(join(result.directory, name)).mode & 0o777).toString(8),
      );
    // Copied files keep the mode of their source. Folders and written files follow the umask.
    const [root, , app, , rules] = modes();
    assert.deepEqual([root, app, rules], ["700", "700", "600"]);
    // docs/deploy.md gives these two commands, so a service user in the group can read the game but not change it.
    for (const args of [
      ["-R", "u=rwX,g=rX,o=", result.directory],
      ["-R", "u=rwX,go=", join(result.directory, "app/data")],
    ])
      assert.equal(spawnSync("chmod", args).status, 0);
    assert.deepEqual(modes(), ["750", "640", "750", "640", "640", "700"]);
  }

  // Move the folder away from the project and its packages. Then start it from another directory.
  const outside = mkdtempSync(join(tmpdir(), "simwren output "));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  cpSync(result.directory, join(outside, "game"), { recursive: true });
  const start = join(outside, "game/app/start.mjs");
  const { child, port, ready } = await startHost(t, [start], outside, {
    SIMWREN_MAX_ROOMS: "1",
    SIMWREN_CONTROL: "1",
  });
  assert.deepEqual(ready, { type: "ready", game: "project", maxRooms: 1, host: "127.0.0.1", port });
  const status = async (path: string, host: string) => {
    const request = get({ host: "127.0.0.1", port, path, headers: { Host: host } });
    const [response] = await once(request, "response");
    response.resume();
    return response.statusCode;
  };
  assert.equal(await status("/", `127.0.0.1:${port}`), 200);
  assert.equal(await status("/", "blocked.invalid"), 403);
  assert.equal(await status("/healthz", "blocked.invalid"), 200);
  assert.equal(await status("/start.mjs", `127.0.0.1:${port}`), 404);

  const url = `ws://127.0.0.1:${port}/play`;
  const origin = { origin: `http://127.0.0.1:${port}` };
  const first = peer<string>(url, { type: "create" }, origin);
  t.after(() => first.socket.terminate());
  await first.until(() => true, 10_000);
  const second = peer<string>(url, { type: "join", invite: first.seat.invite ?? "" }, origin);
  t.after(() => second.socket.terminate());
  const views = await Promise.all(
    [first, second].map(player => player.until(frame => frame.phase === "playing", 10_000)),
  );
  assert.deepEqual(
    views.map(frame => frame.state),
    ["0", "1"],
  );

  // Two hosts can run on one machine. An inherited SIMWREN_CONTROL must not start the control socket, which has one
  // address for the whole machine and would stop the second host. Bad settings and a used port stop the start with their own message.
  const other = await startHost(t, [start], outside, { SIMWREN_CONTROL: "1" });
  assert.notEqual(other.port, port);
  for (const [env, message] of [
    [{ PORT: "http" }, /^Invalid PORT\./],
    [{ PORT: String(port) }, /^The host cannot listen\. Set PORT to a free port/],
  ] as const) {
    const failed = spawnSync(process.execPath, [start], {
      cwd: outside,
      env: hostEnv(env),
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, message);
    assert.doesNotMatch(failed.stdout, /"ready"/);
  }
  // The start script reads every setting before it loads the game, so check the others without a new process.
  for (const [env, message] of [
    [{ PORT: "65536" }, /^Invalid PORT\./],
    [{ PORT: "" }, /^Invalid PORT\./],
    [{ SIMWREN_HOST: "game.invalid" }, /^Invalid SIMWREN_HOST\./],
    [{ SIMWREN_MAX_ROOMS: "0" }, /^Choose a room limit/],
    [{ SIMWREN_ORIGIN: "http://game.invalid" }, /^Use an HTTPS origin/],
  ] as const) {
    const defaults = { SIMWREN_GAME: undefined, SIMWREN_MAX_ROOMS: undefined, SIMWREN_ORIGIN: undefined };
    const failed = await withEnv({ ...defaults, SIMWREN_HOST: undefined, PORT: "0", ...env }, () =>
      capture(() => runImage("project", () => assert.fail("The host must not start."))),
    );
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, message);
    assert.equal(failed.stdout, "");
  }
  if (process.platform === "win32") return;
  const closed = once(child, "close");
  child.kill("SIGTERM");
  assert.deepEqual(await closed, [0, null]);
  assert.equal(await first.closed, 1001);
});

test("deploy --output keeps a path that appears late and removes its own folder after a cancel", {
  timeout: 60_000,
}, async t => {
  const project = splitGame(t);
  emitOnly(project);
  const { cwd, file } = project;
  cpSync("LICENSE", file("node_modules/simwren/LICENSE"));
  const sdk = pathToFileURL(file("node_modules/simwren/dist/")).href;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
       import { resolve } from "node:path";
       import { compileProject } from "${sdk}src/cli/project.js";
       import { outputProject, projectModules } from "${sdk}deploy/stage.js";
       const build = await compileProject();
       const { modules } = await projectModules(build.emitted);
       // The command reads the signal before each step, so a step here runs between two file operations.
       async function run(name, at, step) {
         const controller = new AbortController();
         const { signal } = controller;
         let count = 0;
         signal.throwIfAborted = () => {
           if (++count === at) step(controller);
           AbortSignal.prototype.throwIfAborted.call(signal);
         };
         const error = await outputProject(resolve(name), modules, build.client, signal).then(() => "", e => e.code ?? e.name);
         return [error, existsSync(name) ? readdirSync(name).sort() : null];
       }
       const abort = controller => controller.abort();
       console.log(JSON.stringify([
         await run("late", 1, () => mkdirSync("late")),
         await run("before", 1, abort),
         await run("first", 2, abort),
         await run("last", 5, abort),
         await run("foreign", 3, controller => { writeFileSync("foreign/keep.txt", "mine"); abort(controller); }),
         await run("done", 0, abort),
         readdirSync(".").filter(name => name.startsWith(".simwren-output-")),
       ]));`,
    ],
    { cwd, encoding: "utf8", timeout: 45_000 },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), [
    ["EEXIST", []],
    [20, null],
    [20, null],
    [20, null],
    [20, ["keep.txt"]],
    ["", [".dockerignore", "Dockerfile", "app"]],
    [],
  ]);
});

test("deploy names an import that the image cannot contain before it needs Docker", {
  timeout: 60_000,
}, async t => {
  const project = splitGame(t);
  const { cwd, write, stubCompiler } = project;
  emitOnly(project);
  const deploy = await installedDeploy(cwd, noEngine);
  assert.equal((await deploy([])).code, "docker");
  // Change only one compiled module of the same build.
  stubCompiler();
  write("dist/cards.js", 'import "ws";\nimport "typescript/unstable/ast";\nexport const cards = () => 3;');
  const { status, code, reason, nextStep } = await deploy([]);
  assert.equal(status, 1);
  assert.equal(code, "build", reason);
  assert.match(reason, /^dist\/cards\.js imports typescript\/unstable\/ast\./);
  assert(nextStep);
});

test("deploy names an input that it cannot copy and shows why Docker cannot build", {
  skip: process.platform === "win32",
  timeout: 60_000,
}, async t => {
  const { cwd, bin, file, stubCompiler } = splitGame(t);
  stubCompiler();
  mkdirSync(file("fake"));
  writeFileSync(
    file("fake/docker"),
    `#!/bin/sh
[ "$1" != info ] || exit 0
printf "$*" > "$PATH/called"
echo "COPY failed: no space left" >&2
exit 1
`,
    { mode: 0o700 },
  );
  const env = { DOCKER_HOST: "unix:///fake.sock", PATH: file("fake") };
  const deploy = await installedDeploy(cwd, env);
  // The fixture leaves out the licence of the SDK.
  const incomplete = await deploy(["--output", "copy"]);
  assert.equal(incomplete.status, 1);
  assert.equal(incomplete.code, "build");
  assert.match(incomplete.reason, /simwren[\\/]LICENSE is missing/);
  assert.equal(incomplete.nextStep, "Check the SDK installation.");
  cpSync("LICENSE", file("node_modules/simwren/LICENSE"));
  renameSync(file("index.html"), file("page.html"));
  symlinkSync(file("page.html"), file("index.html"));
  for (const args of [["--output", "copy"], []]) {
    const { status, code, reason, nextStep } = await deploy(args);
    assert.equal(status, 1);
    assert.equal(code, "build");
    assert.equal(reason, "index.html is missing or is not a regular file.");
    assert.match(nextStep, /replace a symbolic link/);
  }
  assert(!existsSync(file("copy")) && !existsSync(file("fake/called")));

  rmSync(file("index.html"));
  renameSync(file("page.html"), file("index.html"));
  const { status, stdout, stderr } = spawnSync(process.execPath, [bin, "deploy", "--json"], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(status, 1, stderr);
  assert.equal(JSON.parse(stdout).code, "build");
  assert.match(readFileSync(file("fake/called"), "utf8"), /^build /);
  assert.match(stderr, /^COPY failed: no space left$/m);
  assert.doesNotMatch(stdout, /COPY failed/);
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
    ['import "../outside.js";', "../outside.js"],
    ['import "../node_modules/kit/index.js";', "../node_modules/kit/index.js"],
    ['import "./stale.js";', "./stale.js"],
    ['import "./missing.js";', "./missing.js"],
    ['import data from "./data.json" with { type: "json" };', "./data.json"],
    ['import "./old.cjs";', "./old.cjs"],
    ['import "./other.js?fresh";', "./other.js?fresh"],
    // Node reads this URL as ./missing, not as the emitted ./other.js.
    ['import "./missing?x/../other.js";', "./missing?x/../other.js"],
    ['import "./missing#x/../other.js";', "./missing#x/../other.js"],
    ['import "./%6fther.js";', "./%6fther.js"],
  ];
  for (const [source, specifier] of cases) {
    const result = await walk(
      t,
      {
        "game.js": source,
        "other.js": "",
        "old.cjs": "",
        "data.json": "{}",
      },
      { extra },
    );
    assert(!result.ok, source);
    assert.equal(result.code, "build");
    assert(result.reason.startsWith("dist/game.js "), result.reason);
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
