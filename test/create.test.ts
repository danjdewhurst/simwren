import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocket } from "ws";
import { execFileSync, spawnSync } from "node:child_process";
import fs, {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { npm } from "./guide-npm.ts";
import { packageFiles } from "./package-files.ts";
import { configure, tools, workspace } from "./starter-fixture.ts";
import { command } from "./cli-process.ts";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createCommand, sdkDependency } from "../src/cli/create.ts";

interface Faults {
  openSync?: (path: string, flags: string) => number;
  writeFileSync?: (fd: number, data: string) => void;
  closeSync?: (fd: number) => void;
}

/** Run create in this process. Faults replace file system functions until it ends. */
async function create(directory: string, options: Record<string, string> = {}, faults: Faults = {}) {
  const { openSync, writeFileSync, closeSync } = fs;
  Object.assign(fs, faults);
  syncBuiltinESMExports();
  try {
    return await createCommand.run({ argument: directory, options: new Map(Object.entries(options)) });
  } finally {
    Object.assign(fs, { openSync, writeFileSync, closeSync });
    syncBuiltinESMExports();
  }
}

/** Create a project and return its directory. */
async function created(...args: Parameters<typeof create>) {
  const result = await create(...args);
  assert(result.ok, JSON.stringify(result));
  return String(result.directory);
}

/** Expect a create failure and return its next step. */
async function refused(...args: Parameters<typeof create>) {
  const result = await create(...args);
  assert(!result.ok);
  assert.equal(result.code, "create");
  return result.nextStep;
}

test("create needs one new directory and never follows or replaces an existing entry", async t => {
  const root = workspace(t);
  assert.match(createCommand.help, /^create DIRECTORY .*--layout responsive/);

  const directory = join(root, "empty");
  const file = join(root, "file");
  const link = join(root, "link");
  const dangling = join(root, "dangling");
  const missing = join(root, "missing");
  mkdirSync(directory);
  writeFileSync(file, "keep");
  symlinkSync(directory, link);
  symlinkSync(missing, dangling);
  assert.equal(command(["create", directory], 1).code, "create");
  for (const path of [file, link, dangling, join(missing, "child")]) await refused(path);
  assert.deepEqual(readdirSync(directory), []);
  assert.equal(readFileSync(file, "utf8"), "keep");
  assert(lstatSync(link).isSymbolicLink());
  assert(lstatSync(dangling).isSymbolicLink());
  assert(!existsSync(missing));
});

test("create cleans up a partial write and permits a retry", async t => {
  const directory = join(workspace(t), "game");
  const write = fs.writeFileSync;
  let writes = 0;
  const nextStep = await refused(
    directory,
    {},
    {
      writeFileSync(fd, data) {
        if (++writes !== 3) return write(fd, data);
        write(fd, data.slice(0, 10));
        throw new Error("disk full");
      },
    },
  );
  assert.equal(writes, 3);
  assert.match(nextStep, /disk space/);
  assert(!existsSync(directory));
  assert.equal(await created(directory), realpathSync(directory));
});

test("create validates the layout before it writes and changes only the browser files", async t => {
  const root = workspace(t);
  const cwd = join(root, "responsive");
  const unknown = await create(cwd, { layout: "../starter" });
  assert.equal(unknown.ok || unknown.code, "usage");
  assert(!existsSync(cwd));

  const minimal = await created(join(root, "minimal"));
  await created(cwd, { layout: "responsive" });
  assert.deepEqual(readdirSync(cwd).sort(), readdirSync(minimal).sort());
  for (const name of readdirSync(cwd)) {
    const source =
      name === "index.html" || name === "client.ts"
        ? join("templates/starter/responsive", name)
        : join(minimal, name);
    assert.deepEqual(readFileSync(join(cwd, name)), readFileSync(source), name);
  }
  assert.doesNotMatch(readFileSync(join(minimal, "index.html"), "utf8"), /<canvas/);
});

test("a fresh starter builds, runs, records, replays and creates another game offline", async t => {
  const root = workspace(t);
  const cwd = join(root, "first game");
  await created(cwd);
  const read = (file: string) => readFileSync(join(cwd, file), "utf8");
  const ignores = read(".gitignore").split("\n");
  assert(ignores.includes("/.screenshots/"));
  assert(ignores.includes("/first.[pP][nN][gG]"));
  assert(!ignores.includes("*.png"));
  // Player saves stay out of Git. The slash keeps a nested folder such as src/data in Git.
  assert(ignores.includes("/data/"));
  assert(ignores.includes("/.simwren/"));
  assert(!ignores.includes("data/"));
  const manifest = JSON.parse(read("package.json"));
  assert.equal(manifest.type, "module");
  assert.equal(read("SIMWREN-NOTICE"), readFileSync("LICENSE", "utf8"));
  assert.equal(realpathSync(manifest.dependencies.simwren.slice("file:".length)), realpathSync("."));
  // The layouts differ only in index.html and client.ts, so one strict compile checks both.
  copyFileSync("templates/starter/responsive/client.ts", join(cwd, "responsive.ts"));
  npm(cwd, "install", "--no-save", ...tools);
  // The checkout build has checked the default library.
  configure(cwd, { compilerOptions: { skipDefaultLibCheck: true } });
  npm(cwd, "run", "build");
  assert.match(read("dist/responsive.js"), /from "simwren\/client"/);
  assert.match(read("dist/client.js"), /from "simwren\/client"/);
  assert.doesNotMatch(read("dist/client.js"), /game\.js/);
  assert.match(read("index.html"), /"simwren\/client":\s*"\/simwren-client\.js"/);
  assert.match(read("index.html"), /src="\/client\.js"/);

  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(join(cwd, "node_modules/.bin/simwren"), [...args, "--json"], {
        cwd,
        encoding: "utf8",
        timeout: 30000,
      }),
    );
  const second = join(root, "second");
  assert.equal(run("create", second).directory, realpathSync(second));
  assert.equal(readFileSync(join(second, "game.ts"), "utf8"), read("game.ts"));
  const played = {
    ok: true,
    gameId: "last-light",
    repeatable: true,
    ticks: 7,
    report: { winner: 0 },
  };
  assert.deepEqual(
    JSON.parse(npm(cwd, "run", "--silent", "playtest", "--", "--record", "match.json")),
    played,
  );
  assert.equal(run("replay", "match.json").ticks, 7);
  assert.deepEqual(run("inspect", "match.json", "--tick", "1"), {
    ok: true,
    tick: 1,
    inputs: [{ match: "offline", step: 0, take: 2 }, null],
    expectedState: { lights: 9, turn: 1, winner: null, match: "offline", step: 1 },
  });

  const { game } = await import(pathToFileURL(join(cwd, "dist/game.js")).href);
  const start = Object.freeze(game.initial());
  assert.deepEqual(game.step(start, [null, null]), start);
  const take = { match: "offline", step: 0, take: 2 };
  assert.equal(game.accepts(take), true);
  assert.equal(game.accepts({ ...take, take: 3 }), false);
  assert.equal(game.legal(start, 1, take), false);
  assert.equal(game.legal(start, 0, { ...take, take: "restart" }), false);
  assert.equal(game.legal({ ...start, match: "new" }, 0, take), false);
  const after = game.step(game.step(start, [take, null]), [null, { ...take, step: 1 }]);
  assert.equal(game.legal(after, 0, take), false);
  const last = { ...start, lights: 1, turn: 1 };
  assert.equal(game.legal(last, 1, take), false);
  const end = game.step(last, [null, { ...take, take: 1 }]);
  assert.equal(end.winner, 1);
  const restart = { ...take, step: 1, take: "restart" };
  assert.equal(game.legal(end, 0, restart), true);
  const reset = game.step(end, [restart, null]);
  assert.deepEqual(reset, { ...start, step: 2 });
  assert.equal(game.legal(reset, 0, take), false);

  const { default: project } = await import(pathToFileURL(join(cwd, "dist/simwren.js")).href);
  const { server, sockets } = project.createHost({});
  t.after(() => {
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  const signal = AbortSignal.timeout(5000);
  await once(server, "listening", { signal });
  const connect = async () => {
    const client = new WebSocket("ws://127.0.0.1:" + server.address().port + "/play");
    t.after(() => client.terminate());
    const [data] = await once(client, "message", { signal });
    return JSON.parse(data.toString()).state;
  };
  const solo = await connect();
  const pair = await connect();
  assert.notEqual(solo.match, "offline");
  assert.notEqual(pair.match, solo.match);
  assert.equal(game.legal(pair, 0, { ...take, match: solo.match }), false);
});

test("create preserves parent traversal through a directory link", {
  skip: process.platform === "win32",
}, async t => {
  const root = workspace(t);
  const a = join(root, "a");
  const b = join(root, "b");
  mkdirSync(join(a, "game"), { recursive: true });
  mkdirSync(join(b, "child"), { recursive: true });
  symlinkSync(join(b, "child"), join(a, "link"));
  const path = join(a, "link") + "/../game";
  assert.equal(await created(path), realpathSync.native(join(b, "game")));
  assert.deepEqual(readdirSync(join(a, "game")), []);
  assert(existsSync(join(b, "game", "package.json")));
});

test("failed creation preserves another writer's replacement file", async t => {
  const directory = join(workspace(t), "game");
  const file = join(directory, "package.json");
  const write = fs.writeFileSync;
  let writes = 0;
  const nextStep = await refused(
    directory,
    {},
    {
      writeFileSync(fd, data) {
        if (++writes !== 3) return write(fd, data);
        write(file + ".new", "replacement");
        renameSync(file + ".new", file);
        throw new Error("disk full");
      },
    },
  );
  assert.equal(readFileSync(file, "utf8"), "replacement");
  assert.match(nextStep, /partial/);
});

test("create refuses a lossy resolution of a parent link", {
  skip: process.platform !== "linux",
}, async t => {
  const root = workspace(t);
  const raw = Buffer.concat([Buffer.from(root + "/"), Buffer.from([255])]);
  const decoded = join(raw.toString(), "game");
  mkdirSync(raw);
  mkdirSync(decoded, { recursive: true });
  const link = join(root, "link");
  symlinkSync(raw, link);
  const target = join(link, "game");
  await refused(target);
  assert.deepEqual(readdirSync(decoded), []);
  assert(!existsSync(target));
});

test("a delayed close failure reports a partial project and closes every descriptor", async t => {
  const directory = join(workspace(t), "game");
  const { openSync, closeSync } = fs;
  const pending = new Set<number>();
  const nextStep = await refused(
    directory,
    {},
    {
      openSync(path, flags) {
        const fd = openSync(path, flags);
        if (flags === "wx") pending.add(fd);
        return fd;
      },
      closeSync(fd) {
        closeSync(fd);
        if (pending.delete(fd) && pending.size === 7) throw new Error("quota");
      },
    },
  );
  assert.match(nextStep, /partial/);
  assert.equal(pending.size, 0);
});

test("create depends on the npm range only for an SDK that npm installed from a registry", t => {
  const root = realpathSync(workspace(t));
  const dependency = (sdk: string, version = "0.1.0") => {
    const result = sdkDependency(sdk, version);
    assert(result.ok, JSON.stringify(result));
    return result.dependency;
  };
  const checkout = join(root, "simwren");
  assert.equal(dependency(checkout), `file:${checkout}`);
  const project = join(root, "game");
  const sdk = join(project, "node_modules", "simwren");
  mkdirSync(sdk, { recursive: true });
  // Without npm's install record, for example after a Yarn Classic install, the copy counts as a registry copy.
  assert.equal(dependency(sdk), "^0.1.0");
  assert.equal(dependency(sdk, ""), `file:${sdk}`);
  const record = (resolved: string, directory = project, key = "node_modules/simwren") =>
    writeFileSync(
      join(directory, "node_modules", ".package-lock.json"),
      JSON.stringify({ packages: { [key]: { version: "0.1.0", resolved } } }),
    );
  record("https://registry.npmjs.org/simwren/-/simwren-0.1.0.tgz");
  assert.equal(dependency(sdk), "^0.1.0");
  // Without a version, the exact registry tarball is still a valid dependency.
  assert.equal(dependency(sdk, ""), "https://registry.npmjs.org/simwren/-/simwren-0.1.0.tgz");
  record("https://registry.npmjs.org/simwren/-/simwren-0.2.0-rc.1.tgz");
  assert.equal(dependency(sdk, "0.2.0-rc.1"), "^0.2.0-rc.1");
  // A private registry with a path prefix serves the same tarball name.
  record("https://npm.example.com/api/npm/simwren/-/simwren-0.1.0.tgz");
  assert.equal(dependency(sdk), "^0.1.0");
  // A remote tarball that is not the registry copy of this version keeps its URL.
  record("https://example.com/builds/simwren-next.tgz");
  assert.equal(dependency(sdk), "https://example.com/builds/simwren-next.tgz");
  record("file:../simwren-0.1.0.tgz");
  assert.equal(dependency(sdk), `file:${sdk}`);
  record("git+ssh://git@github.com/danjdewhurst/simwren.git#0123456789abcdef0123456789abcdef01234567");
  assert.equal(
    dependency(sdk),
    "git+ssh://git@github.com/danjdewhurst/simwren.git#0123456789abcdef0123456789abcdef01234567",
  );
  record("not a url");
  assert.equal(dependency(sdk), `file:${sdk}`);
  writeFileSync(join(project, "node_modules", ".package-lock.json"), "not json");
  assert.equal(dependency(sdk), `file:${sdk}`);

  // npm writes no record for a global install, so a global copy counts as a registry copy.
  const global = join(root, "prefix", "lib", "node_modules", "simwren");
  mkdirSync(global, { recursive: true });
  assert.equal(dependency(global), "^0.1.0");
  // A folder of another name, or a copy deeper in the package folder, is not an installed package.
  assert.equal(
    dependency(join(root, "prefix", "lib", "node_modules", "other")),
    `file:${join(root, "prefix", "lib", "node_modules", "other")}`,
  );
  // A record without this package, or an unreadable record, keeps the file: link.
  const recordedGlobal = join(root, "recorded", "node_modules", "simwren");
  mkdirSync(recordedGlobal, { recursive: true });
  writeFileSync(
    join(root, "recorded", "node_modules", ".package-lock.json"),
    JSON.stringify({ packages: {} }),
  );
  assert.equal(dependency(recordedGlobal), `file:${recordedGlobal}`);

  // pnpm and Bun store registry packages in NAME@VERSION folders.
  const pnpm = join(project, "node_modules", ".pnpm", "simwren@0.1.0", "node_modules", "simwren");
  assert.equal(dependency(pnpm), "^0.1.0");
  const peers = join(project, "node_modules", ".pnpm", "simwren@0.1.0_ws@8.0.0", "node_modules", "simwren");
  assert.equal(dependency(peers), "^0.1.0");
  const bun = join(project, "node_modules", ".bun", "simwren@0.1.0", "node_modules", "simwren");
  assert.equal(dependency(bun), "^0.1.0");
  const pnpmFile = join(
    project,
    "node_modules",
    ".pnpm",
    "simwren@file+..+simwren-0.1.0.tgz",
    "node_modules",
    "simwren",
  );
  assert.equal(dependency(pnpmFile), `file:${pnpmFile}`);

  // npx keeps its copy in a cache that npm can remove, so only registry and git copies give a dependency.
  const cache = join(root, "npm-cache", "_npx", "0123abcd");
  const npx = join(cache, "node_modules", "simwren");
  mkdirSync(npx, { recursive: true });
  record("file:../../../simwren-0.1.0.tgz", cache);
  const refused = sdkDependency(npx, "0.1.0");
  assert.equal(refused.ok, false);
  assert(!refused.ok);
  assert.match(refused.reason, /npx/);
  assert.match(refused.nextStep, /npm install PATH/);
  assert.equal(
    sdkDependency(join(root, "npm-cache", "_npx", "missing", "node_modules", "simwren"), "0.1.0").ok,
    false,
  );
  record("https://registry.npmjs.org/simwren/-/simwren-0.1.0.tgz", cache);
  assert.equal(dependency(npx), "^0.1.0");
  record("git+https://github.com/danjdewhurst/simwren.git#0123456", cache);
  assert.equal(dependency(npx), "git+https://github.com/danjdewhurst/simwren.git#0123456");
});

// Copy the built SDK as an installed package, with links to its dependencies beside it.
function cpSdk(sdk: string) {
  mkdirSync(sdk, { recursive: true });
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  // Copy the packed files by name. Another test can add and remove folders in dist at the same time.
  for (const name of ["package.json", "LICENSE", ...packageFiles()])
    cpSync(name, join(sdk, name), { recursive: true });
  for (const name of Object.keys(manifest.dependencies)) {
    const link = join(sdk, "..", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(resolve("node_modules", name), link);
  }
}

test("create refuses to link a starter to an SDK in the npx cache", t => {
  const root = realpathSync(workspace(t));
  const cache = join(root, "_npx", "0123abcd");
  const sdk = join(cache, "node_modules", "simwren");
  cpSdk(sdk);
  writeFileSync(
    join(cache, "node_modules", ".package-lock.json"),
    JSON.stringify({ packages: { "node_modules/simwren": { resolved: "file:../simwren-0.1.0.tgz" } } }),
  );
  const target = join(root, "game");
  const child = spawnSync(process.execPath, [join(sdk, "dist/src/cli/bin.js"), "create", target, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(child.status, 1, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.code, "create");
  assert.match(result.reason, /npx/);
  assert(!existsSync(target));
});

test("the solo picker accepts a menu number and rejects invalid combinations before creation", async t => {
  const cwd = join(workspace(t), "picked");
  const invalid: Record<string, string>[] = [
    { template: "../starter" },
    { template: "rpg", layout: "responsive" },
  ];
  for (const options of invalid) {
    const result = await create(cwd, options);
    assert.equal(result.ok || result.code, "usage");
    assert(!existsSync(cwd));
  }
  const child = spawnSync(
    process.execPath,
    ["dist/src/cli/bin.js", "create", cwd, "--template", "pick", "--json"],
    { input: "2\n", encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.equal(JSON.parse(child.stdout).directory, realpathSync(cwd));
  assert.match(child.stderr, /platformer.*rpg.*shooter.*survival/s);
  assert.match(readFileSync(join(cwd, "index.html"), "utf8"), /Vault of Thorns/);
});
