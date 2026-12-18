import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  renameSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
  copyFileSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import test from "node:test";
import { sample } from "../examples/studio/sample.ts";
import { writeMedia } from "../examples/assets/media.ts";
import { publishProblems } from "./prepublish.ts";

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
  const [, latest] = changelog.match(/^## \[?(\d+\.\d+\.\d+[^\]\s]*)\]? - \d{4}-\d{2}-\d{2}$/m) ?? [];
  assert.equal(latest, manifest.version);
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[""].version, manifest.version);

  // The bin entry is a shipped, compiled file with a Node shebang in its source.
  assert.deepEqual(Object.keys(manifest.bin), ["simwren", "simwren-studio-mcp"]);
  assert.equal(manifest.bin.simwren, "dist/src/cli/bin.js");
  assert(manifest.files.includes(manifest.bin.simwren));
  assert.match(readFileSync("src/cli/bin.ts", "utf8"), /^#!\/usr\/bin\/env node\n/);

  const forbidden =
    /^(test|examples|scratch|coverage|node_modules|src|deploy\/(?!health\.json$))\/|(^|\/)\.(simwren|env|git)|traces?\/|\.tgz$|\.log$/;
  for (const file of manifest.files) assert.doesNotMatch(file, forbidden, `Private file in package: ${file}`);
  for (const file of ["CHANGELOG.md", "SECURITY.md", "docs/release.md", "docs/dev.md"])
    assert(manifest.files.includes(file), file);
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
    'The newest CHANGELOG.md release heading must be "## [0.2.0] - 2026-12-16".',
    "dist/src/game.js is missing. Run npm run check first.",
    "dist/src/cli/bin.js is missing. Run npm run check first.",
  ]);
  mkdirSync(join(root, "dist/src/cli"), { recursive: true });
  writeFileSync(join(root, "dist/src/game.js"), "");
  writeFileSync(join(root, "dist/src/cli/bin.js"), "");
  changelog("## [0.1.0] - 2026-12-01");
  assert.match(publishProblems(root, now)[0] ?? "", /heading must be/);
  changelog("## [0.2.0] - YYYY-MM-DD\n\n## [0.1.0] - 2026-12-01");
  assert.deepEqual(publishProblems(root, now), [
    "Set the date of 0.2.0 in CHANGELOG.md to today in UTC, 2026-12-16, then commit it.",
  ]);
  changelog("## [Unreleased]\n\n## [0.2.0] - 2026-12-16");
  assert.deepEqual(publishProblems(root, now), []);
  assert.equal(publishProblems(root, new Date("2026-12-17T00:00:00Z")).length, 1);
  // A checkout with CRLF line ends gives the same result.
  writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\r\n\r\n## [0.2.0] - 2026-12-16\r\n");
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
  const failed = spawnSync(process.execPath, [link], { cwd: root, encoding: "utf8", timeout: 5000 });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /prepublishOnly: dist\/src\/game\.js is missing/);
});

test("each relative link in a shipped markdown file names a shipped file and heading", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const shipped = new Set(["LICENSE", "README.md", "package.json", ...manifest.files]);
  const markdown = [...shipped].filter(file => file.endsWith(".md"));
  const anchors = (file: string) =>
    new Set(
      [
        ...readFileSync(file, "utf8")
          .replace(/```[\s\S]*?```/g, "")
          .matchAll(/^#{1,6} (.+)$/gm),
      ].map(([, title = ""]) =>
        title
          .trim()
          .toLowerCase()
          .replace(/[^\p{L}\p{N} _-]/gu, "")
          .replaceAll(" ", "-"),
      ),
    );
  const failures: string[] = [];
  for (const file of markdown) {
    const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
    const links = [
      ...[...text.matchAll(/\]\(([^)\s]+)(?: "[^"]*")?\)/g)].map(match => match[1] ?? ""),
      ...[...text.matchAll(/(?:href|src)="([^"]+)"/g)].map(match => match[1] ?? ""),
    ];
    for (const link of links) {
      if (/^[a-z][a-z+.-]*:/i.test(link)) continue;
      const [path = "", anchor] = link.split("#");
      const target = path === "" ? file : posix.normalize(posix.join(posix.dirname(file), path));
      if (!shipped.has(target)) {
        failures.push(`${file}: ${link} names an unshipped file`);
        continue;
      }
      if (anchor && target.endsWith(".md") && !anchors(target).has(anchor))
        failures.push(`${file}: ${link} names a missing heading`);
    }
  }
  assert.deepEqual(failures, []);
});

test("a separate game compiles and runs against only the SDK tarball", t => {
  const directory = mkdtempSync(join(tmpdir(), "simwren consumer "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const options = { encoding: "utf8", timeout: 30000 } as const;
  const npm = (cwd: string, ...args: string[]) => {
    const cli = process.env.npm_execpath;
    // --dry-run=false keeps pack working when an outer npm command sets npm_config_dry_run.
    const flags = [
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-update-notifier",
      "--dry-run=false",
    ];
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
    "docs/dev.md",
    "docs/assets/simwren.svg",
    "docs/reference.md",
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
  for (const file of docs) assert.ok(manifest.files.includes(file), `Missing README resource: ${file}`);
  for (const file of manifest.files) {
    if (docs.includes(file)) continue;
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
  const compile = (...files: string[]) =>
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
        ...files,
      ],
      { ...options, cwd: directory },
    );
  assert(!existsSync(join(directory, "node_modules/three")));
  compile("main.ts", "simwren.ts");
  execFileSync(process.execPath, ["main.js"], { ...options, cwd: directory });
  verifyCommands(directory);
  const bin = join(directory, "node_modules/.bin/simwren");
  for (const [genre, loss] of Object.entries({
    platformer: ["right", "right"],
    rpg: Array(5).fill("strike"),
    shooter: Array(14).fill("fire"),
    survival: Array(4).fill("chop"),
  })) {
    const cwd = join(directory, genre);
    execFileSync(bin, ["create", cwd, "--template", genre], { cwd: directory });
    npm(cwd, "install", "--no-save", resolve("node_modules/typescript"), resolve("node_modules/@types/node"));
    const options = { cwd, encoding: "utf8", timeout: 30000 } as const;
    const check = JSON.parse(execFileSync(bin, ["check", "--json"], options));
    assert.equal(check.repeatable, true);
    assert.equal(check.report.result, "won");
    assert.deepEqual(JSON.parse(execFileSync(bin, ["playtest", "--json"], options)), check);
    const target = join(cwd, "dist/play.html");
    const original = join(cwd, "previous.html");
    writeFileSync(original, "previous");
    linkSync(original, target);
    const html = join(cwd, "index.html");
    writeFileSync(html, readFileSync(html, "utf8").replace("</body>", "</BODY>"));
    execFileSync(process.execPath, ["export.mjs"], options);
    assert.equal(readFileSync(original, "utf8"), "previous");
    if (genre === "platformer") {
      const saved = readFileSync(target);
      renameSync(join(cwd, "client.ts"), join(cwd, "scene.ts"));
      assert.notEqual(spawnSync(process.execPath, ["export.mjs"], options).status, 0);
      assert.deepEqual(readFileSync(target), saved);
    }
    const standalone = readFileSync(join(cwd, "dist/play.html"), "utf8");
    assert.match(standalone, /data:text\/javascript;base64,/);
    assert.doesNotMatch(standalone, /\/client\.js|\/simwren-client\.js|\{\{/);
    assert.match(standalone, /MIT License/);
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      import assert from "node:assert/strict";
      import {game} from "./dist/game.js";
      for (const invalid of [null,{},["reset"],"cheat",42]) assert(!game.accepts(invalid));
      let state=game.initial();
      for (const move of ${JSON.stringify(loss)}) {
        assert(game.accepts(move));
        const previous=structuredClone(state);
        const next=game.step(state,[move]);
        assert.deepEqual(state,previous);
        assert.notEqual(state,next);
        state=next;
      }
      assert.equal(state.result,"lost");
      assert.deepEqual(game.step(state,[null]),state);
      assert.deepEqual(game.step(state,["reset"]),game.initial());
    `,
      ],
      options,
    );
  }
  verifyStaging(directory);

  // Add the optional renderer only after the headless consumer and image tests.
  npm(directory, "install", resolve("node_modules/three"), resolve("node_modules/@types/three"));
  copyFileSync("test/consumer/scene.ts", join(directory, "scene.ts"));
  compile("scene.ts");
  execFileSync(process.execPath, ["scene.js"], { ...options, cwd: directory });
});

function verifyCommands(directory: string) {
  writeFileSync(join(directory, "studio.json"), JSON.stringify(sample));
  const ping = execFileSync(join(directory, "node_modules/.bin/simwren-studio-mcp"), ["studio.json"], {
    cwd: directory,
    input: '{"jsonrpc":"2.0","method":"ping","id":1}\n',
    encoding: "utf8",
    timeout: 5000,
  });
  assert.deepEqual(JSON.parse(ping), { jsonrpc: "2.0", id: 1, result: {} });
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
  assert.match(run(["verify", "--help"]).help, /--invite-file/);
  assert.equal(run(["verify", "short"], 2).code, "usage");
  assert.match(run(["deploy", "--help"]).help, /--image/);
  assert.match(run(["host", "--help"]).help, /--action/);
  assert.equal(run(["host", "short"], 2).code, "usage");
  assert.equal(run(["deploy", "--game", "other"], 2).code, "usage");
  assert.equal(run(["deploy"], 1).code, "build");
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
        'import {stageProject} from "./node_modules/simwren/dist/deploy/stage.js"; await stageProject("scratch");',
      ],
      { cwd: directory, encoding: "utf8", timeout: 5000 },
    );
  const result = stage();
  assert.equal(result.status, 0, result.stderr);
  const root = join(directory, "scratch", "context");
  const entries = readdirSync(root, { recursive: true, encoding: "utf8" }).map(s => s.replaceAll("\\", "/"));
  assert(entries.includes("app/dist/deploy/project.js"));
  assert(entries.includes("app/dist/deploy/control.js"));
  assert(entries.includes("app/node_modules/ws/LICENSE"));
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
  const closure = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      [
        ...Object.entries(exports)
          .filter(([name, entry]) => name !== "./package.json" && entry !== null)
          .map(([name]) => posix.join("simwren", name)),
        "./dist/deploy/control.js",
        "./dist/deploy/project.js",
      ]
        .map(specifier => `await import(${JSON.stringify(specifier)});`)
        .join("\n"),
    ],
    { cwd: app, encoding: "utf8", timeout: 5000 },
  );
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
