import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { replayChanged } from "../src/cli/commands.ts";
import { describeBuildFailure } from "../src/devtools/build.ts";
import { errorDetail } from "../src/devtools/reload.ts";
import { client, config, entry, fixture, game, html } from "./project-fixture.ts";

test("check uses strict TypeScript, bounded bots and replay before it reports success", t => {
  const { run, write } = fixture(t);
  const checked = run(["check"]);
  assert.deepEqual(checked.result, {
    ok: true,
    gameId: "consumer",
    ticks: 1,
    repeatable: true,
    report: { complete: true },
  });
  assert.match(checked.stderr, /project loaded/);

  write("simwren.ts", entry.replace("Number(view) + 1", "Number(view) + 2"));
  const invalid = run(["check"], 1).result;
  assert.equal(invalid.code, "input");
  assert.equal(invalid.tick, 1);
  assert.match(invalid.reason, /slot 0/);
  write("simwren.ts", entry.replace("maxTicks: 2", "maxTicks: 0"));
  assert.equal(run(["check"], 1).result.code, "budget");
  write("simwren.ts", entry.replace("state.hidden === 1 })", "Number.NaN })"));
  assert.match(run(["check"], 1).result.reason, /summary\.report\.complete/);
  write("simwren.ts", entry);
  write("game.ts", "let count = 0;\n" + game.replace("s.hidden +", "count++ + s.hidden +"));
  const unstable = {
    ok: false,
    code: "repeatability",
    reason: "The replay gave another value at tick 1, $.hidden.",
    nextStep: "Check the initial state and rules for nondeterminism.",
    tick: 1,
    path: "$.hidden",
  };
  assert.deepEqual(run(["check"], 1).result, unstable);
  const played = run(["playtest"], 1).result;
  assert.deepEqual([played.reason, played.tick, played.path], [unstable.reason, 1, "$.hidden"]);
});

test("a replay difference never brings other project data into the result", () => {
  const divergence = {
    ok: true,
    code: "divergence",
    tick: 3,
    path: "$.hand",
    expected: "ace",
    actual: "two",
  };
  assert.deepEqual(replayChanged(divergence), {
    ok: false,
    code: "repeatability",
    reason: "The replay gave another value at tick 3, $.hand.",
    nextStep: "Check the initial state and rules for nondeterminism.",
    tick: 3,
    path: "$.hand",
  });
});

test("a build failure without a position keeps every compiler line", () => {
  const failed = {
    ok: false as const,
    code: "build",
    reason: "TypeScript compilation failed.",
    nextStep: "Check it.",
    inputs: [],
  };
  const diagnostics = "/opt/tsc: cannot execute binary file";
  const { inputs: _, ...failure } = failed;
  assert.deepEqual(describeBuildFailure({ ...failed, diagnostics }), { failure, messages: diagnostics });
});

test("check names the file and line of the first compile error", t => {
  const { run, write } = fixture(t);
  write("game.ts", `${game}\nconst wrong: number = "text";\n`);
  const line = `${game}\n`.split("\n").length;
  const { result, stderr } = run(["check"], 1);
  const message = "TS2322: Type 'string' is not assignable to type 'number'.";
  assert.deepEqual(result, {
    ok: false,
    code: "build",
    reason: `TypeScript compilation failed in game.ts:${line}:7.`,
    nextStep: "Fix the error and retry.",
    file: "game.ts",
    line,
    column: 7,
    message,
  });
  assert.match(stderr, /TS2322/);
  assert.doesNotMatch(stderr, /TSFILE|node_modules/);
});

test("check and playtest reject rules that edit the existing state in place", t => {
  const { run, write, file } = fixture(t);
  const edited = game.replace(/step: \(s(.*?)\) => \(/, "step: (s$1) => (s.hidden++, ");
  assert.notEqual(edited, game);
  write("game.ts", edited);
  const failure = {
    ok: false,
    code: "mutation",
    reason: "Tick 1: step changed the existing state at $.hidden.",
    nextStep: "Copy the data before you change it.",
    tick: 1,
    target: "state",
    path: "$.hidden",
  };
  assert.deepEqual(run(["check"], 1).result, failure);
  assert.deepEqual(run(["playtest", "--record-failure", file("failure.json")], 1).result, {
    ...failure,
    nextStep: `${failure.nextStep} Inspect the private trace with inspect FILE --tick 0.`,
    traceRecorded: true,
  });
  // The trace keeps the state from before the edit.
  assert.deepEqual(run(["inspect", "failure.json", "--tick", "0"]).result.expectedState, { hidden: 0 });
});

test("commands report an import that never settles and exit despite open project handles", t => {
  const { run, write } = fixture(t);
  write("simwren.ts", entry + "\nsetInterval(() => {}, 1000);");
  assert.equal(run(["check"]).result.repeatable, true);
  assert.equal(run(["playtest"]).result.repeatable, true);
  // Finite project work after the result still completes.
  write("simwren.ts", entry + '\nsetTimeout(() => console.error("late work"), 300);');
  assert.match(run(["check"]).stderr, /late work/);
  write("simwren.ts", entry + "\nawait new Promise(() => {});");
  const { result } = run(["check"], 1);
  assert.equal(result.code, "game");
  assert.match(result.reason, /import never finished/);
  assert.match(result.nextStep, /top-level await/);
});

test("a build warns about each import that the default page cannot load", t => {
  const { run, write } = fixture(t);
  const warnings = (args = ["check"]) =>
    [...run(args).stderr.matchAll(/^Warning: (.*)$/gm)].map(([, text]) => text);
  const warning = (name: string, fix: string) =>
    `The page cannot load "${name}", which client.ts imports. ${fix}`;
  const add = (name: string, path: string) =>
    `Add "simwren/${name}": "${path}" to the import map in index.html.`;
  const none = "The default page has no file for this module. Remove the import. For types, use import type.";
  assert.deepEqual(warnings(), []);

  write("art.ts", "export const art = 1;\nexport type Art = number;\n");
  write(
    "client.ts",
    `import type { Art } from "./art.ts";
// import "./comment.ts";
import { art } from "./art.ts";
import { bindControls } from "simwren/ui";
import * as physics from "simwren/physics";
import * as random from "simwren/random";
${client}
const text: Art = art;
console.log('import "./text.ts"', text, bindControls, physics, random);`,
  );
  const expected = [
    warning("simwren/ui", add("ui", "/simwren-ui.js")),
    warning("simwren/physics", add("physics", "/simwren-physics.js")),
    warning("simwren/random", none),
  ];
  assert.deepEqual(warnings(), expected);

  // The page can load a mapped name, a prefix, a served script, an asset and another site.
  const { compilerOptions } = config;
  write(
    "tsconfig.json",
    JSON.stringify({
      ...config,
      compilerOptions: { ...compilerOptions, noUncheckedSideEffectImports: false },
    }),
  );
  const names = '"simwren/ui":"/simwren-ui.js","kit/":"/kit/","/art.js":"/simwren-ui.js"';
  write("index.html", html.replace('"imports":{', `"imports":{${names},`));
  const load = (...list: string[]) =>
    write("client.ts", list.map(name => `import "${name}";\n`).join("") + client);
  load("simwren/ui", "kit/a.js", "./art.ts", "./simwren-level.js", "/assets/a.js");
  assert.deepEqual(warnings(), []);
  // The last name is not a valid URL.
  load("https://example.test/a.js", "//example.test/a.js", "//[");
  assert.deepEqual(warnings(), []);

  // A commented map does not count.
  load("simwren/ui", "./art.ts");
  write("index.html", `<!-- ${html} -->`);
  assert.deepEqual(warnings(), [
    warning("simwren/ui", add("ui", "/simwren-ui.js")),
    warning("simwren/client", add("client", "/simwren-client.js")),
  ]);
  // The check cannot judge these maps.
  const map = (text: string) => `<script type="importmap">${text}</script >`;
  for (const page of [
    map('{"imports":'),
    map('{"scopes":{"/":{"./art.js":"/simwren-ui.js"}}}'),
    map("{}") + map("{}"),
  ]) {
    write("index.html", page);
    assert.deepEqual(warnings(), []);
  }
});

test("a compiler spawn failure without pipes returns a build failure", t => {
  const { cwd } = fixture(t);
  // Isolate the built-in module override from other builds. EMFILE can leave both pipes absent.
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import childProcess from "node:child_process";
    import { EventEmitter } from "node:events";
    import { syncBuiltinESMExports } from "node:module";
    import { buildProject } from "./node_modules/simwren/dist/src/dev.js";
    childProcess.spawn = () => {
      const child = new EventEmitter();
      process.nextTick(() => child.emit("error", new Error("EMFILE")));
      return child;
    };
    syncBuiltinESMExports();
    const result = await buildProject();
    assert.equal(result.ok, false);
    assert.equal(result.code, "build");
  `,
    ],
    { cwd, encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
});

// The message holds a terminal control that stderr must escape.
const broken = `function broken(): never { throw new Error("private detail\\u001b[31m"); }\n`;
const replayed = [
  ["replay", "match.json"],
  ["retest", "match.json", "--require-done"],
];
const hosts = [
  ["dev", "--port", "0"],
  ["rooms", "--port", "0"],
  ["screenshot", "view.png"],
];

/** Expect the usual result on stdout and the message with its first project frame once on stderr. */
function assertDetail(
  { result, stderr }: ReturnType<ReturnType<typeof fixture>["run"]>,
  file = "simwren.ts",
) {
  assert.doesNotMatch(JSON.stringify(result), /private detail|broken/);
  assert.equal(stderr.split("private detail").length, 2, stderr);
  assert(
    stderr.includes(`Error: private detail\\u{1b}[31m\nat broken (./${file}:1:34)\n${result.reason}`),
    stderr,
  );
}

const failedGame = {
  ok: false,
  code: "game",
  reason: "Cannot load or run the game.",
  nextStep: "Run from a trusted game directory. Check the default export in simwren.ts and its rules.",
};

test("a rule, bot or view that throws names its message and first project line on stderr only", t => {
  const { run, write } = fixture(t);
  run(["playtest", "--record", "match.json"]);
  const thrown = {
    ...failedGame,
    reason: `${failedGame.reason} The rules, a bot or a check threw at tick 1.`,
    nextStep: "Check the rules, bots and checks. Stderr shows the error.",
    tick: 1,
  };
  function fails(commands: string[][], file: string, expected = failedGame) {
    for (const args of commands) {
      const failed = run(args, 1);
      assert.deepEqual(failed.result, expected, args.join(" "));
      assertDetail(failed, file);
    }
  }
  write("game.ts", broken + game.replace("s.hidden +", "broken() + s.hidden +"));
  fails([["check"], ["playtest"]], "game.ts", thrown);
  fails(replayed, "game.ts");
  write("game.ts", broken + game.replace("String(slot)", "broken()"));
  fails([["screenshot", "view.png", "--trace", "match.json"]], "game.ts");
  write("game.ts", game);
  write("simwren.ts", broken + entry.replace("Number(view) + 1", "broken()"));
  fails([["check"], ["playtest"]], "simwren.ts", thrown);
});

test("every command that loads the project names an error at its top level", t => {
  const { run, write } = fixture(t);
  run(["playtest", "--record", "match.json"]);
  write("simwren.ts", `${broken}${entry}\nbroken();`);
  for (const args of [["check"], ["playtest"], ["sweep"], ["fuzz"], ...replayed, ...hosts]) {
    const failed = run(args, 1);
    assert.deepEqual(failed.result, failedGame, args.join(" "));
    assertDetail(failed);
  }
});

test("an import of a compiled name tells the author to use the .ts file", t => {
  const { run, write } = fixture(t);
  write("deck.ts", "export const cards: number = 52;\n");
  const hint = "End the import with .ts. Node runs ./deck.ts directly.\n";
  // The compiler accepts this name and suggests it for an import without an extension.
  write("game.ts", `import { cards } from "./deck.js";\nvoid cards;\n${game}`);
  for (const args of [["check"], ["playtest"], ...hosts]) {
    const { result, stderr } = run(args, 1);
    assert.deepEqual(result, failedGame, args.join(" "));
    assert(stderr.includes(`Cannot find module './deck.js' imported from ./game.ts\n${hint}`), stderr);
  }
  write("game.ts", `import { cards } from "./deck";\nvoid cards;\n${game}`);
  assert(run(["playtest"], 1).stderr.includes(hint));
  // Without such a file the hint would be wrong.
  write("game.ts", `import { cards } from "./cards.js";\nvoid cards;\n${game}`);
  assert.doesNotMatch(run(["playtest"], 1).stderr, /End the import/);
});

test("the hint for a compiled name stays inside the project", t => {
  const directory = mkdtempSync(join(tmpdir(), "simwren-hint-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "game");
  for (const file of ["game/deck.ts", "game/node_modules/x/deck.ts", "game-old/deck.ts", "deck.ts"]) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    writeFileSync(join(directory, file), "");
  }
  mkdirSync(join(root, "folder.ts"));
  // Windows does not allow this name.
  if (process.platform !== "win32") writeFileSync(join(root, "a\nb.ts"), "");
  const detail = (path: string, code = "ERR_MODULE_NOT_FOUND") => {
    const url = pathToFileURL(directory).href + path;
    return errorDetail(Object.assign(new Error("missing"), { code, url }), root);
  };
  const hint = "End the import with .ts. Node runs ./deck.ts directly.";
  assert(detail("/game/deck.js").endsWith(`\n${hint}`));
  assert(detail("/game/deck").endsWith(`\n${hint}`));
  // The path of the root can occur again below it.
  if (process.platform !== "win32") {
    const again = join(root, root);
    mkdirSync(again, { recursive: true });
    writeFileSync(join(again, "deck.ts"), "");
    assert(detail(`/game${root}/deck.js`).endsWith(`Node runs .${root}/deck.ts directly.`));
  }
  assert.doesNotMatch(detail("/game/deck.js", "OTHER"), /End the import/);
  for (const path of [
    "/deck.js?from=/game",
    `/deck.js?from=${root}`,
    "/game-old/deck.js",
    "/game/node_modules/x/deck.js",
    "/game/a%0Ab.js",
    "/game/folder.js",
    "/game/deck.mjs",
  ])
    assert.doesNotMatch(detail(path), /End the import/, path);
});

test("a host that the project cannot create names the error before the general failure", t => {
  const { run, write } = fixture(t);
  write(
    "simwren.ts",
    broken +
      entry.replace("export default", "const project =") +
      "\nexport default { ...project, createHost: () => broken(), createRoomHost: () => broken() };",
  );
  for (const [args, code] of [
    [hosts[0], "host"],
    [hosts[1], "host"],
    [hosts[2], "screenshot"],
  ] as const) {
    const failed = run([...(args ?? [])], 1);
    assert.equal(failed.result.code, code);
    assertDetail(failed);
  }
});

test("a thrown value of any kind keeps the result, and a precise reason adds no detail", t => {
  const { run, write } = fixture(t);
  for (const [value, shown] of [
    ['"plain text"', "plain text"],
    ["Object.create(null)", "The project threw a value without text."],
    ['Object.assign(new Error("x"), { message: 1, stack: 2 })', "Error: 1"],
  ] as const) {
    write("simwren.ts", `${entry}\nthrow ${value};`);
    const { result, stderr } = run(["playtest"], 1);
    assert.deepEqual(result, failedGame);
    assert(stderr.includes(`${shown}\n${failedGame.reason}`), stderr);
  }
  // The SDK throws this one. Its own frames do not count as project code.
  write("simwren.ts", "export default {};");
  const invalid = run(["playtest"], 1).stderr;
  assert.equal(
    invalid,
    `TypeError: Export a project from simwren.ts.\n${failedGame.reason} ${failedGame.nextStep}\n`,
  );
  // Node cannot strip this syntax. Its stack has no frame in the file.
  write("simwren.ts", `enum A { B }\n${entry}`);
  assert.match(run(["playtest"], 1).stderr, /^SyntaxError: .*enum.*\nat \.\/simwren\.ts:1\nCannot load/);
  write("simwren.ts", entry.replace("state.hidden === 1 })", "Number.NaN })"));
  assert.doesNotMatch(run(["playtest"], 1).stderr, /Error:|^at /m);
  write("simwren.ts", `${entry}\nawait new Promise(() => {});`);
  assert.doesNotMatch(run(["playtest"], 1).stderr, /ImportStalled|^at /m);
});
