// Verify a release candidate or a published release from a clean project outside this checkout.
//
//   npm run test:release                                 # pack this checkout and install the tarball
//   npm run test:release -- --registry-version 0.1.0     # install the exact version from the npm registry
//   npm run test:release -- --keep                       # keep the temporary projects for inspection
//
// The script reads packages from the registry or the npm cache. It never writes to the registry.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, posix } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { "registry-version": { type: "string" }, keep: { type: "boolean", default: false } },
});
const registryVersion = values["registry-version"];
if (registryVersion !== undefined && !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(registryVersion)) {
  throw new RangeError(`Invalid --registry-version ${registryVersion}. Use an exact version such as 0.1.0.`);
}
const checkout = realpathSync(join(import.meta.dirname, ".."));
const manifest = JSON.parse(readFileSync(join(checkout, "package.json"), "utf8"));
const version: string = registryVersion ?? manifest.version;
const name: string = manifest.name;

// Child processes use this Node binary first, so npm, tsc and the simwren bin run on the same version.
const env = {
  ...process.env,
  PATH: dirname(process.execPath) + delimiter + process.env.PATH,
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
};
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const steps: string[] = [];
function run(cwd: string, command: string, args: string[], label: string) {
  const child = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 300_000 });
  if (child.error || child.status !== 0) {
    process.stderr.write(child.stdout ?? "");
    process.stderr.write(child.stderr ?? "");
    throw new Error(`${label} failed with exit ${child.status}: ${command} ${args.join(" ")}`, {
      cause: child.error,
    });
  }
  steps.push(label);
  return child.stdout;
}
const json = (text: string) => JSON.parse(text.slice(text.indexOf("{")));

const root = realpathSync(mkdtempSync(join(tmpdir(), "simwren-release-")));
assert(!root.startsWith(checkout + "/"), "The clean project must be outside the checkout.");
try {
  const childNode = run(root, "node", ["-p", "process.version"], "node version").trim();
  assert.equal(childNode, process.version, "Child processes must use the same Node binary.");

  // 1. Choose the package source.
  let spec = `${name}@${version}`;
  let archive: { filename: string; size: number; unpackedSize: number; entryCount: number } | undefined;
  if (registryVersion === undefined) {
    run(checkout, npm, ["run", "--silent", "build"], "build");
    const [packed] = JSON.parse(
      run(checkout, npm, ["pack", "--ignore-scripts", "--json", "--pack-destination", root], "pack"),
    );
    archive = {
      filename: packed.filename,
      size: packed.size,
      unpackedSize: packed.unpackedSize,
      entryCount: packed.entryCount,
    };
    spec = join(root, packed.filename);
    const forbidden = /^(test|examples|src|scratch|coverage|node_modules)\/|(^|\/)\.(simwren|env|git)|\.tgz$/;
    for (const { path } of packed.files) assert.doesNotMatch(path, forbidden, `Private file packed: ${path}`);
  }

  // 2. Install the package in an empty ESM project and import each public entry point.
  const consumer = join(root, "consumer");
  mkdirSync(consumer);
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "release-consumer", private: true, type: "module" }),
  );
  run(consumer, npm, ["install", spec], "install package");
  const installed = join(consumer, "node_modules", name);
  const published = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  assert.equal(published.name, name);
  assert.equal(published.version, version);
  assert.equal(published.private, undefined);
  const files = readdirSync(installed, { recursive: true, encoding: "utf8" }).map(s =>
    s.replaceAll("\\", "/"),
  );
  for (const file of files)
    assert.doesNotMatch(file, /^(test|examples|src|node_modules)\/|(^|\/)\.(simwren|env)/);
  const entries = Object.keys(published.exports).map(key => posix.join(name, key));
  writeFileSync(
    join(consumer, "imports.js"),
    [
      ...entries.map(entry => `await import(${JSON.stringify(entry)});`),
      'await import("simwren/dist/src/game.js").then(',
      '  () => { throw new Error("A deep import resolved."); },',
      '  error => { if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error; },',
      ");",
      'console.log("imports ok");',
    ].join("\n"),
  );
  assert.equal(run(consumer, "node", ["imports.js"], "import entry points").trim(), "imports ok");
  const help = json(run(consumer, join(consumer, "node_modules/.bin/simwren"), ["--help", "--json"], "help"));
  assert.match(help.help, /Usage: simwren /);

  // 3. Follow the standalone game workflow from the reference.
  const game = join(root, "last-light");
  const create =
    registryVersion === undefined
      ? run(root, join(consumer, "node_modules/.bin/simwren"), ["create", game, "--json"], "create")
      : run(
          root,
          process.platform === "win32" ? "npx.cmd" : "npx",
          ["--yes", spec, "create", game, "--json"],
          "create",
        );
  assert.equal(json(create).ok, true);
  const dependency = JSON.parse(readFileSync(join(game, "package.json"), "utf8")).dependencies[name];
  assert.equal(dependency, registryVersion === undefined ? `file:${realpathSync(installed)}` : `^${version}`);
  run(game, npm, ["install"], "game install");
  const linked = JSON.parse(readFileSync(join(game, "node_modules", name, "package.json"), "utf8"));
  assert.equal(linked.version, version, `The game installed ${name}@${linked.version}. Expected ${version}.`);
  const check = json(run(game, npm, ["run", "--silent", "check"], "check"));
  assert.equal(check.ok, true);
  const playtest = json(
    run(game, npm, ["run", "--silent", "playtest", "--", "--record", "match.json"], "playtest"),
  );
  assert.equal(playtest.ok, true);
  assert.equal(playtest.repeatable, true);
  const bin = join(game, "node_modules/.bin/simwren");
  const replay = json(run(game, bin, ["replay", "match.json", "--json"], "replay"));
  assert.equal(replay.ok, true);
  assert.equal(replay.ticks, playtest.ticks);
  const inspect = json(run(game, bin, ["inspect", "match.json", "--tick", "1", "--json"], "inspect"));
  assert.equal(inspect.ok, true);

  const npmVersion = run(root, npm, ["--version"], "npm version").trim();
  console.log(
    JSON.stringify(
      {
        ok: true,
        name,
        version,
        source: registryVersion === undefined ? "tarball" : "registry",
        node: process.version,
        npm: npmVersion,
        archive,
        entryPoints: entries.length,
        ticks: playtest.ticks,
        steps,
        ...(values.keep ? { directory: root } : {}),
      },
      null,
      2,
    ),
  );
} finally {
  if (!values.keep) rmSync(root, { recursive: true, force: true });
}
