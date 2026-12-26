import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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
import { privateHost, readClientImports, startDevHost } from "../src/dev.ts";
import { listImports, serverEntries } from "../src/devtools/imports.ts";
import { defineProject } from "../src/project.ts";
import { moduleRoutes } from "../src/server/client-files.ts";
import { startDev } from "./dev-process.ts";
import { client, linkedFixture as fixture, game, html } from "./project-fixture.ts";
import { rawGet } from "./raw-get.ts";

/** Run the client walk on a hand-written dist folder. `extra` files exist, but this build did not emit them. */
async function walk(
  t: TestContext,
  files: Record<string, string>,
  {
    extra = {},
    change,
    page = html,
  }: { extra?: Record<string, string>; change?: () => void; page?: string } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "simwren client "));
  const home = process.cwd();
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const emitted = { "client.js": "", "game.js": "", "simwren.js": 'import "./game.js";', ...files };
  for (const [name, text] of Object.entries({ ...emitted, ...extra })) {
    mkdirSync(dirname(join(directory, "dist", name)), { recursive: true });
    writeFileSync(join(directory, "dist", name), text);
  }
  writeFileSync(join(directory, "index.html"), page);
  process.chdir(directory);
  try {
    change?.();
    const { modules, warnings } = await readClientImports(
      Object.keys(emitted).map(name => join("dist", name)),
    );
    return { modules, warnings, names: [...modules.keys()].sort() };
  } finally {
    process.chdir(home);
  }
}

test("the client walk follows nested and cyclic static imports and nothing else", async t => {
  const result = await walk(t, {
    "client.js": [
      'import { connect } from "simwren/client";',
      'import { game } from "./game.js";',
      'import "./my rules/deck.mjs";',
      '// import "./comment.js";',
      'const later = () => import("./later.js");',
    ].join("\n"),
    "game.js": 'export { cards } from "./my rules/deck.mjs";',
    "my rules/deck.mjs": 'import "../cards.js";\nimport "../client.js";',
    "cards.js": 'import "./my rules/deck.mjs";',
    "comment.js": "",
    "later.js": "",
    "secret.js": "",
  });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.names, ["cards.js", "game.js", "my rules/deck.mjs"]);
  const routes = moduleRoutes(result.modules);
  assert.deepEqual(Object.keys(routes).sort(), ["/cards.js", "/game.js", "/my%20rules/deck.mjs"]);
  assert.equal(Buffer.from(routes["/cards.js"]?.[1] ?? []).toString(), 'import "./my rules/deck.mjs";');
  // A client without game imports serves none of them.
  assert.deepEqual((await walk(t, {})).names, []);
});

test("the client walk refuses each module that the page must not load and names the import", async t => {
  const extra = { "stale.js": "", "../outside.js": "", "../node_modules/kit/index.js": "" };
  const cases: [source: string, specifier: string, fix: RegExp][] = [
    ['import "../simwren.js";', "../simwren.js", /never serves simwren\.ts/],
    ['import "../rules/../simwren.js";', "../rules/../simwren.js", /never serves simwren\.ts/],
    ['import "../../outside.js";', "../../outside.js", /into the game directory/],
    [
      'import "../../node_modules/kit/index.js";',
      "../../node_modules/kit/index.js",
      /into the game directory/,
    ],
    ['import "../stale.js";', "../stale.js", /did not emit dist\/stale\.js/],
    ['import "../missing.js";', "../missing.js", /did not emit/],
    ['import data from "../data.json" with { type: "json" };', "../data.json", /plain paths/],
    ['import "../%6fther.js";', "../%6fther.js", /plain paths/],
    ['import "../other.js?fresh";', "../other.js?fresh", /plain paths/],
    ['import "../other.js#fresh";', "../other.js#fresh", /plain paths/],
    [String.raw`import "..\\other.js";`, "..\\other.js", /./],
    ['import "/other.js";', "/other.js", /by a relative path/],
    ['import "../rooms.js";', "../rooms.js", /uses \/rooms\.js for its own file/],
    ['import "../simwren-dev/kit.js";', "../simwren-dev/kit.js", /for its own file/],
    ['import "../files.js";', "../files.js", /imports "node:fs"/],
    ['import "../bare.js";', "../bare.js", /imports "fs\/promises"/],
    ['import "../socket.js";', "../socket.js", /imports "ws"/],
    ['import "../host.js";', "../host.js", /imports "simwren\/server"/],
    ['import "../broken.js";', "../broken.js", /cannot parse/],
    ['import "simwren/random";', "simwren/random", /no file for this module/],
    ['import "three";', "three", /no file for this module/],
  ];
  // One client imports a module for each case, so one walk checks them all.
  const decks = cases.map((_, index) => `rules/deck${index}.js`);
  const { names, warnings } = await walk(
    t,
    {
      "client.js": decks.map(name => `import "./${name}";`).join("\n"),
      ...Object.fromEntries(cases.map(([source], index) => [`rules/deck${index}.js`, source])),
      "data.json": "{}",
      "other.js": "",
      "rooms.js": "",
      "simwren-dev/kit.js": "",
      // The secret is only reachable through a module that the host refuses.
      "files.js": 'import "node:fs";\nimport "./secret.js";',
      "secret.js": "",
      "bare.js": 'export * from "fs/promises";',
      "socket.js": 'import "ws";',
      "host.js": 'import "simwren/server";',
      "broken.js": "const = 1;",
    },
    { extra },
  );
  assert.deepEqual(names, decks.toSorted());
  assert.equal(warnings.length, cases.length, warnings.join("\n"));
  for (const [index, [source, specifier, fix]] of cases.entries()) {
    const start = `The page cannot load "${specifier}", which rules/deck${index}.ts imports. `;
    const found = warnings.filter(warning => warning.startsWith(start));
    assert.equal(found.length, 1, source);
    assert.match(found[0] ?? "", fix);
  }
});

test("the client walk warns only about names that the page and its import map cannot load", async t => {
  const map = (text: string) => `<script type="importmap">${text}</script >`;
  const load = async (page: string, ...names: string[]) => {
    const files = { "client.js": names.map(name => `import "${name}";`).join("\n"), "art.js": "" };
    return (await walk(t, files, { page })).warnings;
  };
  // The page can load a mapped name, a prefix, a served script, an asset and another site.
  const names = '"simwren/ui":"/simwren-ui.js","kit/":"/kit/","/art.js":"/simwren-ui.js"';
  assert.deepEqual(
    await load(
      map(`{"imports":{${names}}}`),
      ...["simwren/ui", "kit/a.js", "./art.js", "./simwren-level.js", "/assets/a.js"],
      // The last name is not a valid URL.
      ...["https://example.test/a.js", "//example.test/a.js", "//["],
    ),
    [],
  );
  // A commented map does not count.
  const missing = (name: string) =>
    `The page cannot load "simwren/${name}", which client.ts imports. Add "simwren/${name}": "/simwren-${name}.js" to the import map in index.html.`;
  assert.deepEqual(await load(`<!-- ${html} -->`, "simwren/ui", "simwren/client"), [
    missing("ui"),
    missing("client"),
  ]);
  // A node: name is a valid URL, but no page can load it.
  const [builtin, ...others] = await load(html, "node:fs");
  assert.match(builtin ?? "", /cannot load "node:fs", which client\.ts imports\. .*Remove the import/);
  assert.deepEqual(others, []);
  assert.deepEqual(await load(map('{"imports":{"node:fs":"/assets/fs.js"}}'), "node:fs"), []);
  // The check cannot judge these maps.
  for (const page of [
    map('{"imports":'),
    map('{"scopes":{"/":{"./art.js":"/simwren-ui.js"}}}'),
    map("{}") + map("{}"),
  ])
    assert.deepEqual(await load(page, "simwren/ui", "./art.js"), []);
});

test("an import map that names a server module or hides the check cannot publish it", async t => {
  const files = {
    "client.js": 'import "./files.js";\nimport "./simwren.js";\nimport "./rules.js";\nimport "./moved.js";',
    "files.js": 'import "node:fs";',
    "rules.js": "",
    "moved.js": "",
  };
  const map = (text: string) => `<script type="importmap">${text}</script>`;
  const mapped = await walk(t, files, {
    page: map('{"imports":{"node:fs":"/fs.js","/moved.js":"/simwren-ui.js"}}'),
  });
  // The page loads the target of a mapped path, so the host does not serve the game file there.
  assert.deepEqual(mapped.names, ["rules.js"]);
  assert.equal(mapped.warnings.length, 2);
  const unread = await walk(t, files, { page: map('{"imports":') });
  assert.deepEqual(unread.names, ["moved.js", "rules.js"]);
  // The refusal does not depend on the map, but a bare name can load through a map that the check cannot read.
  assert.equal(unread.warnings.length, 2);
  assert.match(unread.warnings.join("\n"), /"\.\/simwren\.js"[\s\S]*"\.\/files\.js"/);
});

test("the client walk refuses a symbolic link to a module or its folder", {
  skip: process.platform === "win32",
}, async t => {
  const files = { "client.js": 'import "./rules/deck.js";', "rules/deck.js": "// PRIVATE" };
  const changes: Record<string, () => void> = {
    file() {
      renameSync("dist/rules/deck.js", "secret.js");
      symlinkSync("../../secret.js", "dist/rules/deck.js");
    },
    folder() {
      renameSync("dist/rules", "rules");
      symlinkSync("../rules", "dist/rules");
    },
    dist() {
      renameSync("dist", "build");
      symlinkSync("build", "dist");
    },
    directory() {
      rmSync("dist/rules/deck.js");
      mkdirSync("dist/rules/deck.js");
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    const { names, warnings } = await walk(t, files, { change });
    assert.deepEqual(names, [], name);
    assert.match(
      warnings.join("\n"),
      /^.*dist\/rules\/deck\.js is not a regular file inside dist\..*$/,
      name,
    );
  }
});

test("a failed import check serves no game module and says so", async t => {
  const node = process.execPath;
  process.execPath = join(tmpdir(), "missing-node");
  try {
    const { names, warnings } = await walk(t, { "client.js": 'import "./game.js";' });
    assert.deepEqual(names, []);
    assert.match(warnings[0] ?? "", /^Cannot check the imports of client\.ts/);
  } finally {
    process.execPath = node;
  }
});

test("a rebuild reads the imports of only the changed modules again", async t => {
  const files = { "client.js": 'import "./rules/a.js";', "rules/a.js": 'import "./b.js";', "rules/b.js": "" };
  const first = await walk(t, files);
  assert.deepEqual([first.names, first.warnings], [["rules/a.js", "rules/b.js"], []]);
  const node = process.execPath;
  process.execPath = join(tmpdir(), "missing-node");
  try {
    const again = await walk(t, files);
    assert.deepEqual([again.names, again.warnings], [first.names, []]);
    // A changed module needs the process that is missing here.
    const changed = await walk(t, { ...files, "rules/a.js": 'import "./b.js";\n' });
    assert.match(changed.warnings[0] ?? "", /^Cannot check the imports of client\.ts/);
  } finally {
    process.execPath = node;
  }
  // The new text decides, not the text of the last walk.
  assert.deepEqual((await walk(t, { ...files, "rules/a.js": "" })).names, ["rules/a.js"]);
});

test("the list of server entries matches the imports of each public SDK module", async () => {
  const { exports } = JSON.parse(readFileSync("package.json", "utf8"));
  const entries = Object.entries(exports as Record<string, { import?: string }>).flatMap(([name, target]) =>
    target?.import ? [[posix.join("simwren", name), posix.normalize(target.import)] as const] : [],
  );
  // List each round of files together, because each call starts a process.
  const imports = new Map<string, string[]>();
  let round = entries.map(([, file]) => file);
  while (round.length) {
    const lists = await listImports(round.map(file => readFileSync(file, "utf8")));
    for (const [index, file] of round.entries()) {
      const list = lists?.[index];
      assert(list && "imports" in list, file);
      imports.set(
        file,
        list.imports.map(name => (name.startsWith(".") ? posix.join(posix.dirname(file), name) : name)),
      );
    }
    round = [...new Set([...imports.values()].flat())].filter(
      name => name.startsWith("dist/") && !imports.has(name),
    );
  }
  const found = entries.flatMap(([name, entry]) => {
    const reached = new Set([entry]);
    // The loop also visits the names that it adds.
    for (const file of reached) for (const next of imports.get(file) ?? []) reached.add(next);
    return [...reached].some(file => file === "ws" || file.startsWith("node:")) ? [name] : [];
  });
  assert.deepEqual(found.sort(), serverEntries);
});

const shared = "export const shared = 1;\n";
/** The client reaches `rules/shared.ts` and `rules/deep.ts`. Only the server reaches the others. */
function splitClient(t: TestContext) {
  const project = fixture(t);
  const { file, write } = project;
  mkdirSync(file("rules"));
  write("rules/shared.ts", `export { deep } from "./deep.ts";\n${shared}`);
  write("rules/deep.ts", 'import { shared } from "./shared.ts";\nexport const deep = () => shared;\n');
  write("rules/secret.ts", 'export const secret = "PRIVATE";\n');
  write(
    "game.ts",
    `import { shared } from "./rules/shared.ts";\nimport "./rules/secret.ts";\n${game}\nvoid shared;`,
  );
  write("client.ts", `import { deep } from "./rules/shared.ts";\n${client}\nvoid deep;`);
  return project;
}
const servedModules = ["/rules/deep.js", "/rules/shared.js"];
const hidden = [
  "/game.js",
  "/simwren.js",
  "/rules/secret.js",
  "/rules/shared.ts",
  "/dist/rules/shared.js",
  "/rules/../game.js",
  "/rules/%2e%2e/game.js",
  "/rules",
];
async function assertServed(port: number, file: (name: string) => string) {
  for (const path of servedModules) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.equal(await response.text(), readFileSync(file(`dist${path}`), "utf8"));
  }
  for (const path of hidden) assert.equal((await rawGet(port, path)).status, 404, path);
}

test("dev and rooms serve and name only the modules that the client imports, and a custom route wins", {
  timeout: 60_000,
}, async t => {
  const { cwd, bin, file, run, stubCompiler } = splitClient(t);
  const notice =
    "The page loads these game modules, so every player can read them: rules/deep.js, rules/shared.js.";
  const checked = run(["check"]);
  assert(checked.stderr.includes(notice), checked.stderr);
  assert.doesNotMatch(checked.stderr, /Warning/);
  await assertHosts(t, cwd, file);
  // The sources stay the same, so both commands can use the first build.
  stubCompiler();
  for (const command of ["dev", "rooms"]) {
    const child = spawn(process.execPath, [bin, command, "--port", "0", "--json"], { cwd });
    const exited = once(child, "close");
    t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    try {
      const [line] = await Promise.race([
        once(createInterface({ input: child.stdout }), "line", { signal: t.signal }),
        exited.then(() => assert.fail(stderr)),
      ]);
      await assertServed(JSON.parse(line).port, file);
      assert(stderr.includes(notice), stderr);
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  }
});

/** A dev host and a private host serve the same modules of the current build, and a custom route wins. */
async function assertHosts(t: TestContext, cwd: string, file: (name: string) => string) {
  const home = process.cwd();
  process.chdir(cwd);
  t.after(() => process.chdir(home));
  const emitted = ["client", "game", "simwren", "rules/shared", "rules/deep", "rules/secret"].map(
    name => `dist/${name}.js`,
  );
  const { modules } = await readClientImports(emitted);
  const project = defineProject(
    { slots: 1, tickMs: 100, initial: () => 0, accepts: (v): v is number => v === 1, step: () => 0 },
    { gameId: "counter", rulesRevision: "1", bots: [() => null], maxTicks: 0, done: () => true },
  );
  const live = await startDevHost(project, 0, modules);
  t.after(() => live.close());
  await assertServed(live.port, file);
  const custom = await startDevHost(
    {
      ...project,
      createHost: files =>
        project.createHost({ ...files, "/rules/deep.js": ["text/javascript", Buffer.from("// custom")] }),
    },
    0,
    modules,
  );
  t.after(() => custom.close());
  assert.equal(await (await fetch(`http://127.0.0.1:${custom.port}/rules/deep.js`)).text(), "// custom");
  let routes: string[] = [];
  const rooms = privateHost(
    {
      ...project,
      createRoomHost: (files, options) => {
        routes = Object.keys(files);
        assert(project.createRoomHost);
        return project.createRoomHost(files, options);
      },
    },
    modules,
  );
  rooms.sockets.close();
  await rooms.rooms.stop();
  assert.deepEqual(routes.filter(path => path.startsWith("/rules/")).sort(), servedModules);
  assert(!routes.includes("/game.js"));
}

test("a reload adds and removes the game modules of the client", { timeout: 60_000 }, async t => {
  const { cwd, bin, write, file, stubCompiler } = fixture(t);
  stubCompiler();
  /** Save the client with the output that TypeScript would give it. */
  function save(imports: string) {
    write("dist/client.js", imports);
    write("client.ts", imports + client);
  }
  const { child, exited, port, until, waitForStderr } = await startDev(t, cwd, bin);
  const status = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).status;
  try {
    assert.equal(await status("/game.js"), 404);
    save('import "./game.js";\n');
    await until(data => data.generation === 2);
    assert.equal(await status("/game.js"), 200);
    await waitForStderr(/Reloaded build 2\.\nThe page loads these game modules, .*: game\.js\./);
    // A failed build keeps the modules of the running room.
    rmSync(file("dist/client.js"));
    write("client.ts", "const broken: string = 1;");
    await until(data => !data.building && !data.build.ok);
    assert.equal(await status("/game.js"), 200);
    save("");
    await until(data => data.generation === 3);
    // The file is still in dist, but the client no longer imports it.
    assert(existsSync(file("dist/game.js")));
    assert.equal(await status("/game.js"), 404);
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
});
