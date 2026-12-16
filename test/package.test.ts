import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("a separate game compiles and runs against only the private SDK tarball", t => {
  const directory = mkdtempSync(join(tmpdir(), "simwren consumer "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(manifest.private, true);
  assert.equal(manifest.license, "MIT");
  const options = { encoding: "utf8", timeout: 30000 } as const;
  const npm = (cwd: string, ...args: string[]) => {
    const cli = process.env.npm_execpath;
    const flags = ["--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier"];
    return execFileSync(cli ? process.execPath : "npm", [...(cli ? [cli] : []), ...args, ...flags], {
      ...options,
      cwd,
    });
  };

  // npm test has already built the package. Avoid a second compiler writing to dist during parallel tests.
  const [archive] = JSON.parse(npm(process.cwd(), "pack", "--pack-destination", directory, "--json"));
  assert.deepEqual(
    archive.files.map((file: { path: string }) => file.path).sort(),
    ["LICENSE", "README.md", "package.json", ...manifest.files].sort(),
  );
  const docs = [
    "docs/agent-guide.md",
    "docs/assets/simwren.svg",
    "docs/reference.md",
    "docs/rooms.md",
    "docs/capture.md",
  ];
  for (const file of docs) assert.ok(manifest.files.includes(file), `Missing README resource: ${file}`);
  for (const file of manifest.files) {
    if (docs.includes(file)) continue;
    if (file.startsWith("templates/starter/responsive/")) {
      assert.match(file, /^templates\/starter\/responsive\/(index\.html|client\.ts)$/);
    } else if (file.startsWith("templates/starter/")) {
      assert.match(
        file,
        /^templates\/starter\/(README\.md|index\.html|(game|client|simwren)\.ts|(package|tsconfig)\.json)$/,
      );
    } else assert.match(file, /^dist\/src\/[\w/-]+\.(js|d\.ts)$/);
  }

  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  for (const name of ["game.ts", "main.ts", "simwren.ts"])
    copyFileSync(join("test/consumer", name), join(directory, name));
  // Resolve all dependencies from npm ci, including when the runner has no registry cache.
  npm(
    directory,
    "install",
    join(directory, archive.filename),
    ...Object.keys(manifest.dependencies).map(name => resolve("node_modules", name)),
  );
  execFileSync(
    process.execPath,
    [
      resolve("node_modules/typescript/bin/tsc"),
      "--ignoreConfig",
      "--rewriteRelativeImportExtensions",
      "--module",
      "NodeNext",
      "--target",
      "ES2023",
      "--strict",
      "--types",
      "node",
      "--skipLibCheck",
      "false",
      "main.ts",
      "simwren.ts",
    ],
    { ...options, cwd: directory },
  );
  execFileSync(process.execPath, ["main.js"], { ...options, cwd: directory });
  verifyCommands(directory);
});

function verifyCommands(directory: string) {
  const bin = join(directory, "node_modules/.bin/simwren");
  const run = (args: string[], status = 0) => {
    const child = spawnSync(bin, [...args, "--json"], { cwd: directory, encoding: "utf8", timeout: 5000 });
    assert.ifError(child.error);
    assert.equal(child.status, status, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.ok, status === 0);
    if (status !== 0) assert(result.nextStep && child.stderr.includes(result.nextStep));
    return result;
  };
  const starter = join(directory, "new game");
  assert.equal(run(["create", starter, "--layout", "responsive"]).directory, realpathSync(starter));
  assert.match(readFileSync(join(starter, "index.html"), "utf8"), /<canvas/);
  const entry = join(directory, "simwren.ts");
  writeFileSync(
    entry,
    'import out, { log } from "node:console"; console.log("diagnostic"); out.info("default"); log("named");\n' +
      readFileSync(entry, "utf8"),
  );
  assert.doesNotMatch(run(["replay", "--help"]).help, /seed/);
  assert.match(run(["--help"]).help, /Usage: simwren /);
  const file = "match.json";
  const expected = { ok: true, gameId: "consumer", ticks: 1, repeatable: true, report: { complete: true } };
  assert.deepEqual(run(["playtest", "--record", file]), expected);
  assert.equal(run(["replay", file]).ticks, 1);
  assert.equal(run(["inspect", file, "--tick", "1"]).expectedState.hidden, 1);
  assert.equal(run(["playtest", "--game", "tide-call"], 2).code, "usage");
  assert.equal(run(["playtest", "--record", file], 1).code, "write");
  const trace = JSON.parse(readFileSync(join(directory, file), "utf8"));
  writeFileSync(join(directory, "foreign.json"), JSON.stringify({ ...trace, gameId: "../other" }));
  assert.equal(run(["replay", "foreign.json"], 1).code, "unknown-game");
  const rules = join(directory, "game.ts");
  writeFileSync(rules, readFileSync(rules, "utf8").replace("s.hidden +", "1 + s.hidden +"));
  const mismatch = run(["replay", file], 1);
  assert.equal(mismatch.code, "divergence");
  assert.equal(mismatch.tick, 1);
  assert.equal(mismatch.path, "$.hidden");
  assert.equal(mismatch.actual, 2);
  assert.equal(run(["playtest"], 1).code, "budget");
  writeFileSync(join(directory, "simwren.ts"), 'throw new Error("private game detail");');
  assert.equal(run(["replay", file], 1).code, "game");
  assert.match(run(["playtest", "--help"]).help, /--record/);
  assert.equal(run(["inspect", file, "--tick", "0"]).tick, 0);
  rmSync(join(directory, "simwren.ts"));
  const missing = run(["playtest"], 1);
  assert.equal(missing.code, "game");
  assert.match(missing.nextStep, /simwren\.ts/);
}
