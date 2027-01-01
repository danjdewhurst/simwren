import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import test from "node:test";
import { writeMedia } from "../examples/assets/media.ts";
import { sample } from "../examples/studio/sample.ts";
import { inventory } from "./guides.ts";
import { packageFiles } from "./package-files.ts";
import { installPackage } from "./package-fixture.ts";
import { checkSdkInventory } from "./package-inventory.ts";
import { latestRelease, publishProblems, validReleaseDate } from "./prepublish.ts";
import { link } from "./starter-fixture.ts";

test("Git ignores the private traces, saves and worlds of a checkout", () => {
  for (const file of ["traces/match.json", "saves/seed-dash/ana.json", "garden/garden/world.json"]) {
    const { status } = spawnSync("git", ["check-ignore", "--quiet", ".simwren/" + file]);
    assert.equal(status, 0, file);
  }
});

test("the manifest describes a public release that matches the changelog", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(manifest.name, "simwren");
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.license, "MIT");
  assert.equal(manifest.author, "Daniel Dewhurst");
  assert.match(manifest.version, /^\d+\.\d+\.\d+(-[\w.]+)?$/);
  assert.equal(manifest.engines.node, ">=24");
  assert.deepEqual(manifest.publishConfig, { access: "public" });
  assert.equal(manifest.repository.url, "git+https://github.com/danjdewhurst/simwren.git");
  assert.equal(manifest.bugs.url, "https://github.com/danjdewhurst/simwren/issues");
  // The publish guard runs no tests and no nested npm while the publish credentials are in the environment.
  assert.equal(manifest.scripts.prepublishOnly, "node test/prepublish.ts");
  assert.deepEqual(manifest.dependencies["@types/node"], ">=24");
  assert.equal(manifest.dependencies.qr, "~0.7.2");
  // Each entry point resolves for import and require-style resolvers, and tools can read package.json.
  assert.equal(manifest.exports["./package.json"], "./package.json");
  for (const [name, entry] of Object.entries(manifest.exports)) {
    if (name === "./package.json") continue;
    assert.deepEqual(Object.keys(entry as object), ["types", "import", "default"], name);
    const { import: file, default: fallback } = entry as { import: string; default: string };
    assert.equal(fallback, file, name);
  }
  assert.equal(manifest.scripts.prepack, "npm run build");

  // The newest release heading in the changelog names the version that npm will publish.
  const changelog = readFileSync("CHANGELOG.md", "utf8");
  const release = latestRelease(changelog);
  assert.equal(release?.version, manifest.version);
  assert(release?.date);
  if (release.date === "Pending") assert.match(manifest.version, /-/);
  else assert(validReleaseDate(release.date, new Date().toISOString().slice(0, 10)));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[""].version, manifest.version);

  // All compiled commands need a Node shebang in the archive.
  assert.deepEqual(manifest.bin, {
    simwren: "dist/src/cli/bin.js",
    "simwren-host": "dist/src/cli/host-helper.js",
    "simwren-studio-mcp": "dist/examples/studio/mcp.js",
  });
  const files = packageFiles();
  for (const file of Object.values(manifest.bin) as string[]) {
    assert(files.includes(file), file);
    assert.match(readFileSync(file, "utf8"), /^#!\/usr\/bin\/env node\n/, file);
  }

  const forbidden =
    /^(test|examples|scratch|coverage|node_modules|src|deploy\/(?!health\.json$))\/|(^|\/)\.(simwren|env|git)|traces?\/|\.tgz$|\.log$/;
  for (const file of files) assert.doesNotMatch(file, forbidden, `Private file in package: ${file}`);
  for (const file of ["CHANGELOG.md", "SECURITY.md", "docs/release.md", "docs/dev.md"])
    assert(files.includes(file), file);
  const readme = readFileSync("README.md", "utf8");
  assert.match(readme, /npm install simwren/);
  assert.match(readme, /npx simwren create/);
  assert.match(readme, /\]\(CHANGELOG\.md\)/);
  assert.match(readme, /\]\(docs\/release\.md\)/);
});

test("the publish guard needs a dated changelog entry for the version and a build", t => {
  const root = mkdtempSync(join(tmpdir(), "simwren publish "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = new Date("2026-12-16T23:59:00Z");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "simwren", version: "0.2.0" }));
  const changelog = (text: string) => writeFileSync(join(root, "CHANGELOG.md"), `# Changelog\n\n${text}\n`);
  assert.deepEqual(publishProblems(root, now), [
    "The newest CHANGELOG.md release heading must name version 0.2.0.",
    "dist/src/game.js is missing. Run npm run check first.",
    "dist/src/cli/bin.js is missing. Run npm run check first.",
  ]);
  mkdirSync(join(root, "dist/src/cli"), { recursive: true });
  writeFileSync(join(root, "dist/src/game.js"), "");
  writeFileSync(join(root, "dist/src/cli/bin.js"), "");
  changelog("## [0.2.0] - Pending");
  assert.match(publishProblems(root, now)[0] ?? "", /Set the date/);
  changelog("## [0.1.0] - 2026-12-01");
  assert.match(publishProblems(root, now)[0] ?? "", /heading must name/);
  changelog("## [0.2.0] - YYYY-MM-DD\n\n## [0.1.0] - 2026-12-01");
  assert.deepEqual(publishProblems(root, now), [
    "Set the date of 0.2.0 in CHANGELOG.md to a valid YYYY-MM-DD on or before 2026-12-16 UTC.",
  ]);
  changelog("## [Unreleased]\n\n## [0.2.0] - 2026-12-16");
  assert.deepEqual(publishProblems(root, now), []);
  assert.deepEqual(publishProblems(root, new Date("2026-12-17T00:00:00Z")), []);
  const linkUrl = "https://github.com/danjdewhurst/simwren/compare/v0.1.0...v0.2.0";
  const linked = `## [0.2.0](${linkUrl})`;
  changelog(`${linked} (2024-02-29)\n\n## [0.1.0] - 2024-02-01`);
  assert.deepEqual(publishProblems(root, now), []);
  for (const date of ["2026-12-17", "2026-02-29", "2026-1-01", "Pending"]) {
    changelog(`${linked} (${date})`);
    assert.match(publishProblems(root, now)[0] ?? "", /Set the date/, date);
  }
  for (const heading of [
    `## [0.2.1](${linkUrl}) (2026-12-16)`,
    `${linked} 2026-12-16`,
    "## [0.2.0]() (2026-12-16)",
  ]) {
    changelog(`${heading}\n\n## [0.2.0] - 2026-12-15`);
    assert.match(publishProblems(root, now)[0] ?? "", /heading must name/, heading);
  }
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "0.2.1-rc.1" }));
  changelog("## [0.2.1-rc.1] - Pending");
  assert.match(publishProblems(root, now)[0] ?? "", /Set the date/);
  // A checkout with CRLF line ends gives the same result.
  writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\r\n\r\n## [0.2.1-rc.1] - 2026-12-16\r\n");
  assert.deepEqual(publishProblems(root, now), []);
  // The guard finishes quickly and starts no npm process.
  const started = performance.now();
  const child = spawnSync(process.execPath, [resolve("test/prepublish.ts")], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: "" },
    timeout: 5000,
  });
  assert(performance.now() - started < 5000);
  // The real clock decides the result here, so check only that the guard ran and reports by exit status.
  assert(child.status === 0 || /prepublishOnly: Set the date/.test(child.stderr), child.stderr);
  // Without a build the guard always fails, also through a linked path to the script.
  rmSync(join(root, "dist"), { recursive: true });
  const link = join(root, "guard.ts");
  symlinkSync(resolve("test/prepublish.ts"), link);
  const failed = spawnSync(process.execPath, [link], { cwd: root, encoding: "utf8", timeout: 30_000 });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /prepublishOnly: dist\/src\/game\.js is missing/);
});

test("each relative link in a shipped markdown file names a shipped file and heading", () => {
  const shipped = new Set(["LICENSE", "README.md", "package.json", ...packageFiles()]);
  inventory(shipped);
});

test("SDK inventory rejects omitted and unexpected entries", () => {
  const { exports } = JSON.parse(readFileSync("package.json", "utf8"));
  const files = packageFiles();
  checkSdkInventory(exports, files);
  const missing = { ...exports };
  delete missing["./client"];
  assert.throws(() => checkSdkInventory(missing, files), assert.AssertionError);
  assert.throws(
    () => checkSdkInventory({ ...exports, "./extra": exports["."] }, files),
    assert.AssertionError,
  );
  assert.throws(
    () =>
      checkSdkInventory(
        exports,
        files.filter((file: string) => file !== "dist/src/game.d.ts"),
      ),
    assert.AssertionError,
  );
  assert.throws(() => checkSdkInventory(exports, [...files, "dist/src/extra.js"]), assert.AssertionError);
});

test("a separate game compiles and runs against only the SDK tarball", t => {
  const options = { encoding: "utf8", timeout: 30000 } as const;
  const { directory, manifest, archive } = installPackage(t);
  const packed = archive.files.map((file: { path: string }) => file.path).sort();
  const files = packageFiles();
  assert.deepEqual(packed, ["LICENSE", "README.md", "package.json", ...files].sort());
  const docs = [
    "docs/agent-guide.md",
    "docs/examples.md",
    "docs/dev.md",
    "docs/assets/simwren.svg",
    "docs/reference.md",
    "docs/sdk-3d.md",
    "docs/sdk-api.md",
    "docs/sdk-cli.md",
    "docs/sdk-demos.md",
    "docs/sdk-media.md",
    "docs/sdk-projects.md",
    "docs/sdk-rules.md",
    "docs/sdk-studio.md",
    "docs/sdk-ui.md",
    "docs/rooms.md",
    "docs/capture.md",
    "docs/chat.md",
    "docs/deploy.md",
    "docs/physics.md",
    "docs/prediction.md",
    "docs/balance.md",
    "docs/rpg.md",
    "docs/matchmaking.md",
    "docs/fair-play.md",
    "docs/spectators.md",
    "docs/vehicles.md",
    "docs/host.md",
    "docs/plugins.md",
    "docs/layout.md",
    "docs/studio-mcp.md",
    "docs/release.md",
    "CHANGELOG.md",
    "SECURITY.md",
  ];
  for (const file of docs) assert.ok(files.includes(file), `Missing README resource: ${file}`);
  for (const file of files) {
    if (docs.includes(file)) continue;
    if (file === "dist/studio-runtime.json") continue;
    if (file === "docker/Dockerfile" || file === "deploy/health.json") continue;
    if (file.startsWith("dist/examples/studio/")) {
      assert.match(
        file,
        /^dist\/examples\/studio\/(mcp|mcp-project|mcp-request|game|navigation|behaviour|transform|simulation)\.js$/,
      );
    } else if (file.startsWith("dist/deploy/")) {
      assert.match(
        file,
        /^dist\/deploy\/(cli|config|control|docker|stage|probe|runtime|project|verify)\.(js|d\.ts)$/,
      );
    } else if (file.startsWith("templates/host/")) {
      assert.match(file, /^templates\/host\/(README\.md|start\.mjs)$/);
    } else if (file.startsWith("templates/arcade/")) {
      assert.match(
        file,
        /^templates\/arcade\/(README\.md|index\.html|export\.mjs|(client|simwren)\.ts|(platformer|rpg|shooter|survival)\/(game|scene)\.ts)$/,
      );
    } else if (file.startsWith("templates/starter/responsive/")) {
      assert.match(file, /^templates\/starter\/responsive\/(index\.html|client\.ts)$/);
    } else if (file.startsWith("templates/starter/")) {
      assert.match(
        file,
        /^templates\/starter\/(README\.md|index\.html|(game|client|simwren)\.ts|(package|tsconfig)\.json)$/,
      );
    } else assert(file.startsWith("dist/src/"), file);
  }

  const installed = JSON.parse(readFileSync(join(directory, "node_modules/simwren/package.json"), "utf8"));
  assert(packed.includes("dist/studio-runtime.json"));
  checkSdkInventory(installed.exports, packed);
  assert.deepEqual(installed.bin, manifest.bin);

  for (const name of ["game.ts", "main.ts", "scene.ts", "simwren.ts"])
    copyFileSync(join("test/consumer", name), join(directory, name));
  const compile = (...args: string[]) =>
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
        ...args,
      ],
      { ...options, cwd: directory },
    );
  // A game without the optional renderer must not need its types, so compile every other entry without three.
  const renderer = ["./camera3d", "./follow3d", "./model3d"];
  const entries = Object.keys(manifest.exports).filter(
    name => name !== "./package.json" && !renderer.includes(name),
  );
  writeFileSync(
    join(directory, "entries.ts"),
    entries.map((name, i) => `import type * as entry${i} from "${posix.join("simwren", name)}";`).join("\n"),
  );
  assert(!existsSync(join(directory, "node_modules/three")));
  // The checkout build compiles with the same target and types, so it has checked the default library.
  compile("main.ts", "simwren.ts", "entries.ts", "--skipLibCheck", "false", "--skipDefaultLibCheck");
  execFileSync(process.execPath, ["main.js"], { ...options, cwd: directory });
  verifyCommands(directory);
  verifyStaging(directory);

  // Add the renderer last. The checkout build has checked all declarations of three, which take most of a full
  // check. A copy as a .ts file still checks each packed declaration that uses them.
  link(directory, resolve("node_modules/three"), resolve("node_modules/@types/three"));
  const declarations = renderer.map(name => {
    const file = join(directory, "node_modules/simwren", manifest.exports[name].types);
    const copy = file.replace(/\.d\.ts$/, "-declarations.ts");
    copyFileSync(file, copy);
    return copy;
  });
  compile("scene.ts", ...declarations, "--skipLibCheck");
  execFileSync(process.execPath, ["scene.js"], { ...options, cwd: directory });
});

// Check the installed commands. The CLI, dev, deploy and verify tests cover their options and failures.
function verifyCommands(directory: string) {
  writeFileSync(join(directory, "studio.json"), JSON.stringify(sample));
  const ping = execFileSync(join(directory, "node_modules/.bin/simwren-studio-mcp"), ["studio.json"], {
    cwd: directory,
    input: '{"jsonrpc":"2.0","method":"ping","id":1}\n',
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.deepEqual(JSON.parse(ping), { jsonrpc: "2.0", id: 1, result: {} });
  const bin = join(directory, "node_modules/.bin/simwren");
  const run = (args: string[], status = 0) => {
    const child = spawnSync(bin, [...args, "--json"], {
      cwd: directory,
      // A test must never use Docker.
      env: { ...process.env, DOCKER_HOST: "tcp://example.invalid:2375" },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, status, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.ok, status === 0);
    if (status !== 0) assert(result.nextStep && child.stderr.includes(result.nextStep));
    return result;
  };
  const { help } = run(["--help"]);
  assert.match(help, /^Usage: simwren /);
  for (const command of [
    /^ {2}create DIRECTORY /m,
    /^ {2}playtest .*--record/m,
    /^ {2}replay .*--seed N/m,
    /^ {2}deploy .*--image/m,
    /^ {2}host .*--action/m,
    /^ {2}verify .*--invite-file/m,
  ])
    assert.match(help, command);
  assert.doesNotMatch(help, /recorded gameId/);
  assert.match(run(["target", "doctor", "--help"]).help, /target doctor/);
  assert.match(run(["publish", "--help"]).help, /publish --target/);
  assert.match(run(["status", "--help"]).help, /status/);
  assert.equal(run(["publish", "--target", "missing"], 1).code, "unknown-target");
  assert.equal(run(["deploy", "--game", "other"], 2).code, "usage");
  assert.equal(run(["deploy"], 1).code, "build");
  // This command loads a module only when it runs, so the help above does not prove that the package has it.
  assert.equal(run(["verify", "a".repeat(64)], 1).code, "host");
  const starter = join(directory, "new game");
  assert.equal(run(["create", starter, "--layout", "responsive"]).directory, realpathSync(starter));
  assert.match(readFileSync(join(starter, "index.html"), "utf8"), /<canvas/);
  // A tarball install links the new game to the installed copy, so npm install works before a release.
  const { dependencies } = JSON.parse(readFileSync(join(starter, "package.json"), "utf8"));
  assert.equal(dependencies.simwren, `file:${realpathSync(join(directory, "node_modules/simwren"))}`);
  const entry = join(directory, "simwren.ts");
  writeFileSync(
    entry,
    'import out, { log } from "node:console"; console.log("diagnostic"); out.info("default"); log("named");\n' +
      readFileSync(entry, "utf8"),
  );
  const file = "match.json";
  const expected = { ok: true, gameId: "consumer", ticks: 1, repeatable: true, report: { complete: true } };
  assert.deepEqual(run(["playtest", "--record", file]), expected);
  assert.equal(run(["replay", file]).ticks, 1);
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
  // Inspection needs only the trace.
  rmSync(entry);
  assert.equal(run(["inspect", file, "--tick", "1"]).expectedState.hidden, 1);
  const missing = run(["playtest"], 1);
  assert.equal(missing.code, "game");
  assert.match(missing.nextStep, /simwren\.ts/);
}

function verifyStaging(directory: string) {
  const dist = join(directory, "dist");
  mkdirSync(dist);
  for (const name of ["game.js", "simwren.js"]) copyFileSync(join(directory, name), join(dist, name));
  writeFileSync(join(dist, "client.js"), "// client");
  writeFileSync(join(directory, "index.html"), "<title>Stage</title>");
  writeFileSync(join(directory, ".env"), "PRIVATE_VALUE=example");
  writeFileSync(join(dist, "private.js"), "do not copy");
  mkdirSync(join(directory, ".simwren", "traces"), { recursive: true });
  writeFileSync(join(directory, ".simwren", "traces", "match.json"), "{}");
  writeMedia(directory);
  writeFileSync(join(directory, "assets/undeclared.png"), "do not copy");
  copyFileSync("examples/assets/assets.json", join(directory, "assets.json"));
  const stage = () =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        [
          'import {projectModules, stageProject} from "./node_modules/simwren/dist/deploy/stage.js";',
          'const built = await projectModules(["dist/game.js", "dist/simwren.js", "dist/private.js"]);',
          'await stageProject("scratch", built.modules);',
        ].join("\n"),
      ],
      { cwd: directory, encoding: "utf8", timeout: 30_000 },
    );
  const result = stage();
  assert.equal(result.status, 0, result.stderr);
  const root = join(directory, "scratch", "context");
  const entries = readdirSync(root, { recursive: true, encoding: "utf8" }).map(s => s.replaceAll("\\", "/"));
  assert(entries.includes("app/dist/deploy/project.js"));
  assert(entries.includes("app/dist/deploy/control.js"));
  assert(entries.includes("app/node_modules/ws/LICENSE"));
  // A new volume for player saves gets the mode of this empty folder.
  assert.deepEqual(readdirSync(join(root, "app/data")), []);
  if (process.platform !== "win32") assert.equal(statSync(join(root, "app/data")).mode & 0o777, 0o700);
  assert(entries.includes("app/docs/assets/simwren.svg"));
  assert(entries.includes("app/dist/src/client/lobby.js"));
  assert(entries.includes("app/dist/src/level.js"));
  assert(entries.includes("app/dist/src/physics.js"));
  assert(entries.includes("app/dist/src/predict.js"));
  assert(entries.includes("app/dist/src/character.js"));
  assert(entries.includes("app/dist/src/inventory.js"));
  assert(entries.includes("app/dist/src/client/model3d.js"));
  assert(entries.includes("app/dist/src/client/follow3d.js"));
  assert(entries.includes("app/dist/src/client/camera3d.js"));
  // Each public entry and both image entry points must load from the staged files alone. A copy outside the
  // project keeps Node from finding the installed packages in a parent node_modules. The entry points start
  // nothing unless they are the main module.
  const app = join(mkdtempSync(join(tmpdir(), "simwren closure ")), "app");
  cpSync(join(root, "app"), app, { recursive: true });
  const { exports } = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
  // A load alone does not start the worker of simwren/balance, so run one short match.
  const balance = `
    const { runBalance } = await import("simwren/balance");
    const match = \`export const createMatch = () => ({
      game: { slots: 2, initial: () => 0, accepts: () => true, step: n => n + 1 },
      bots: [() => null, () => null],
      done: n => n === 1,
      outcome: () => ({ winner: null, objective: true }),
    });\`;
    await runBalance(new URL("data:text/javascript," + encodeURIComponent(match)), {
      gameId: "closure", rulesRevision: "1", firstSeed: 0, pairs: 1, maxTicks: 2, variants: ["one"], strategies: ["a", "b"],
    });`;
  // A worker refuses the --input-type flag of its parent, so run a file.
  writeFileSync(
    join(app, "closure.mjs"),
    [
      ...Object.entries(exports)
        .filter(([name, entry]) => name !== "./package.json" && entry !== null)
        .map(([name]) => posix.join("simwren", name)),
      "./dist/deploy/control.js",
      "./dist/deploy/project.js",
    ]
      .map(specifier => `await import(${JSON.stringify(specifier)});`)
      .concat(balance)
      .join("\n"),
  );
  const closure = spawnSync(process.execPath, ["closure.mjs"], {
    cwd: app,
    encoding: "utf8",
    timeout: 30_000,
  });
  rmSync(dirname(app), { recursive: true, force: true });
  assert.equal(closure.status, 0, closure.stderr);
  assert.deepEqual(
    entries.filter(name => name.startsWith("app/dist/live/")).sort(),
    [
      "assets",
      "assets.json",
      "assets/chime.wav",
      "assets/lamps.png",
      "assets/star.ttf",
      "assets/wren.png",
      "client.js",
      "game.js",
      "index.html",
      "simwren.js",
    ].map(file => "app/dist/live/" + file),
  );
  assert(entries.includes("app/dist/src/client/assets.js"));
  assert(entries.includes("app/dist/src/client/audio.js"));
  assert(entries.includes("app/dist/src/client/voice.js"));
  assert(entries.includes("app/dist/src/server/chat.js"));
  assert(entries.includes("app/dist/src/server/assets.js"));
  assert(!entries.some(path => /\.env|private\.js|match\.json|\.ts$|examples|src\/cli\b/.test(path)));
  // Developer reload, diagnostics and the replay debugger stay out of the image.
  assert(!entries.some(path => /devtools|dist\/src\/dev\.js/.test(path)));
  rmSync(join(directory, "assets/star.ttf"));
  const missing = stage();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing file assets\/star\.ttf for asset "star"/);
  writeMedia(directory);
  if (process.platform !== "win32") {
    rmSync(join(directory, "index.html"));
    symlinkSync(".env", join(directory, "index.html"));
    const rejected = stage();
    assert.equal(rejected.status, 1);
    assert(!rejected.stderr.includes("PRIVATE_VALUE"));
  }
}
