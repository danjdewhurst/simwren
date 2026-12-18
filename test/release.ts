// Verify a release candidate or a published release from a clean project outside this checkout.
//
//   npm run test:release                                 # pack this checkout and install the tarball
//   npm run test:release -- --registry-version 0.1.0     # install the exact version from the npm registry
//   npm run test:release -- --keep                       # keep the temporary projects for inspection
//
// The script reads packages from the registry or the npm cache. It never writes to the registry. It runs on POSIX
// systems only. Run it with the Node.js binary to test: child processes use that binary and its npm.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import {
  copyFileSync,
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
  npm_config_loglevel: "warn",
};
const steps: string[] = [];
let active: ChildProcess | undefined;
async function run(cwd: string, command: string, args: string[], label: string) {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 });
  active = child;
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", chunk => (stderr += chunk));
  const status = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  }).finally(() => (active = undefined));
  if (status !== 0) {
    process.stderr.write(stdout);
    process.stderr.write(stderr);
    throw new Error(`${label} failed with exit ${status}: ${command} ${args.join(" ")}`);
  }
  steps.push(label);
  return stdout;
}
const json = (text: string) => JSON.parse(text.slice(text.indexOf("{")));
// Compare release versions without a semver dependency. A ^ range on 0.x keeps the minor number.
function satisfiesCaret(actual: string, base: string) {
  const parse = (value: string) => (value.split("-")[0] ?? "").split(".").map(Number);
  const [a, b] = [parse(actual), parse(base)];
  if (actual === base) return true;
  if (actual.includes("-")) return false;
  const fixed = b[0] === 0 ? 2 : 1;
  for (let index = 0; index < fixed; index++) if (a[index] !== b[index]) return false;
  for (let index = fixed; index < 3; index++)
    if (a[index] !== b[index]) return (a[index] ?? 0) > (b[index] ?? 0);
  return true;
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "simwren-release-")));
assert(!root.startsWith(checkout + "/"), "The clean project must be outside the checkout.");
// An interrupted run stops the current child and removes the temporary projects.
for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  process.once(signal, () => {
    active?.kill("SIGTERM");
    let kept = values.keep;
    if (!kept) {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // The stopped child can still write files for a moment.
        kept = true;
      }
    }
    process.stderr.write(`Stopped by ${signal}.${kept ? ` Kept ${root}.` : ""}\n`);
    process.exit(code);
  });
}
try {
  const childNode = (await run(root, "node", ["-p", "process.execPath"], "node version")).trim();
  assert.equal(childNode, process.execPath, "Child processes must use the same Node binary.");
  // npm sets npm_node_execpath to the Node binary that runs npm itself.
  const npmNode = (
    await run(
      root,
      "npm",
      ["exec", "--yes=false", "--", "node", "-p", "process.env.npm_node_execpath"],
      "npm node",
    )
  ).trim();
  assert.equal(
    realpathSync(npmNode),
    realpathSync(process.execPath),
    "npm must run on the same Node binary.",
  );

  // 1. Choose the package source.
  let spec = `${name}@${version}`;
  let archive:
    | { filename: string; integrity: string; size: number; unpackedSize: number; entryCount: number }
    | undefined;
  if (registryVersion === undefined) {
    await run(checkout, "npm", ["run", "--silent", "build"], "build");
    const [packed] = JSON.parse(
      await run(checkout, "npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", root], "pack"),
    );
    archive = {
      filename: packed.filename,
      integrity: packed.integrity,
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
  await run(consumer, "npm", ["install", "--save-exact", spec], "install package");
  const installed = join(consumer, "node_modules", name);
  const published = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  assert.equal(published.name, name);
  assert.equal(published.version, version);
  assert.equal(published.private, undefined);
  const files = readdirSync(installed, { recursive: true, encoding: "utf8" });
  for (const file of files)
    assert.doesNotMatch(file, /^(test|examples|src|node_modules)\/|(^|\/)\.(simwren|env)/);
  const entries = Object.keys(published.exports).map(key => posix.join(name, key));
  writeFileSync(
    join(consumer, "imports.js"),
    [
      ...entries.map(entry =>
        entry.endsWith(".json")
          ? `await import(${JSON.stringify(entry)}, { with: { type: "json" } });`
          : `await import(${JSON.stringify(entry)});`,
      ),
      'await import("simwren/dist/src/game.js").then(',
      '  () => { throw new Error("A deep import resolved."); },',
      '  error => { if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error; },',
      ");",
      'console.log("imports ok");',
    ].join("\n"),
  );
  assert.equal((await run(consumer, "node", ["imports.js"], "import entry points")).trim(), "imports ok");
  // Earlier registry packages lack the trial APIs. Always exercise the checkout.
  if (registryVersion === undefined || !/^0\.[01]\./.test(version)) {
    for (const file of ["consumer/game.ts", "consumer/trials.mjs", "fixtures/save-v1.json"]) {
      copyFileSync(join(checkout, "test", file), join(consumer, posix.basename(file)));
    }
    await run(consumer, "node", ["trials.mjs"], "vehicles, balance and save upgrade");
  }
  const help = json(
    await run(consumer, join(consumer, "node_modules/.bin/simwren"), ["--help", "--json"], "help"),
  );
  assert.match(help.help, /Usage: simwren /);

  // 3. Follow the standalone game workflow from the reference.
  const game = join(root, "last-light");
  const create =
    registryVersion === undefined
      ? await run(root, join(consumer, "node_modules/.bin/simwren"), ["create", game, "--json"], "create")
      : await run(root, "npx", ["--yes", spec, "create", game, "--json"], "create");
  assert.equal(json(create).ok, true);
  const dependency = JSON.parse(readFileSync(join(game, "package.json"), "utf8")).dependencies[name];
  assert.equal(dependency, registryVersion === undefined ? `file:${realpathSync(installed)}` : `^${version}`);
  // The generated range may include newer candidates. Match the exact trial pin on the registry path.
  const pin = registryVersion !== undefined && version.includes("-");
  await run(game, "npm", pin ? ["install", "--save-exact", spec] : ["install"], "game install");
  if (pin)
    assert.equal(JSON.parse(readFileSync(join(game, "package.json"), "utf8")).dependencies[name], version);
  const linked = JSON.parse(readFileSync(join(game, "node_modules", name, "package.json"), "utf8"));

  // A registry game depends on ^VERSION, so npm can install a later patch release.
  assert(
    registryVersion === undefined || pin
      ? linked.version === version
      : satisfiesCaret(linked.version, version),
    `The game installed ${name}@${linked.version}. Expected ${registryVersion === undefined || pin ? "" : "^"}${version}.`,
  );
  const check = json(await run(game, "npm", ["run", "--silent", "check"], "check"));
  assert.equal(check.ok, true);
  const playtest = json(
    await run(game, "npm", ["run", "--silent", "playtest", "--", "--record", "match.json"], "playtest"),
  );
  assert.equal(playtest.ok, true);
  assert.equal(playtest.repeatable, true);
  const bin = join(game, "node_modules/.bin/simwren");
  const replay = json(await run(game, bin, ["replay", "match.json", "--json"], "replay"));
  assert.equal(replay.ok, true);
  assert.equal(replay.ticks, playtest.ticks);
  const inspect = json(await run(game, bin, ["inspect", "match.json", "--tick", "1", "--json"], "inspect"));
  assert.equal(inspect.ok, true);

  const npmVersion = (await run(root, "npm", ["--version"], "npm version")).trim();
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
        starterVersion: linked.version,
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
