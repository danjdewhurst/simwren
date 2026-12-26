import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after, beforeEach, suite, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import { replayChanged } from "../src/cli/commands.ts";
import { describeBuildFailure } from "../src/devtools/build.ts";
import { errorDetail } from "../src/devtools/reload.ts";
import { client, entry, fixture, game, installedCommands, linkedFixture, trace } from "./project-fixture.ts";

// Most cases break only the rules or simwren.ts, so they share one project and need no TypeScript.
const { cwd, run, start, write, file, reset, stubCompiler } = fixture({ after });
stubCompiler();
write("match.json", trace);
beforeEach(reset);
const call = await installedCommands({ cwd, file });

test("check and playtest name the first value that a replay changes", async t => {
  write("game.ts", "let count = 0;\n" + game.replace("s.hidden +", "count++ + s.hidden +"));
  const unstable = {
    ok: false,
    code: "repeatability",
    reason: "The replay gave another value at tick 1, $.hidden.",
    nextStep: "Check the initial state and rules for clocks, random values and variables outside the state.",
    tick: 1,
    path: "$.hidden",
  };
  assert.deepEqual((await call(t, "check")).result, unstable);
  assert.deepEqual((await call(t, "playtest")).result, unstable);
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
    nextStep: "Check the initial state and rules for clocks, random values and variables outside the state.",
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

test("check and playtest reject rules that edit the existing state in place", async t => {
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
  assert.deepEqual((await call(t, "check")).result, failure);
  assert.deepEqual((await call(t, "playtest", { "record-failure": "failure.json" })).result, {
    ...failure,
    nextStep: `${failure.nextStep} Inspect the private trace with inspect FILE --tick 0.`,
    traceRecorded: true,
  });
  // The trace keeps the state from before the edit.
  assert.deepEqual(JSON.parse(readFileSync(file("failure.json"), "utf8")).initialState, { hidden: 0 });
});

test("a compiler spawn failure without pipes returns a build failure", async t => {
  // EMFILE can leave both pipes absent.
  const spawn = t.mock.method(childProcess, "spawn", () => {
    const child = new EventEmitter();
    process.nextTick(() => child.emit("error", new Error("EMFILE")));
    return child;
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await call(t, "check")).result.code, "build");
    assert.equal(spawn.mock.callCount(), 1);
  } finally {
    spawn.mock.restore();
    syncBuiltinESMExports();
  }
});

// The message holds a terminal control that stderr must escape.
const broken = `function broken(): never { throw new Error("private detail\\u001b[31m"); }\n`;

/** Run commands on the same sources at the same time, each in its own process. */
const startAll = (
  { start }: Pick<ReturnType<typeof fixture>, "start">,
  commands: string[][],
  status: number,
) => Promise.all(commands.map(async args => ({ args, ...(await start(args, status)) })));

/** Expect the usual result on stdout and the message with its first project frame once on stderr. */
function assertDetail({ result, stderr }: { result: object; stderr: string }, file = "simwren.ts") {
  assert.doesNotMatch(JSON.stringify(result), /private detail|broken/);
  assert.equal(stderr.split("private detail").length, 2, stderr);
  assert(stderr.includes(`Error: private detail\\u{1b}[31m\nat broken (./${file}:1:34)`), stderr);
}

const failedGame = {
  ok: false,
  code: "game",
  reason: "Cannot load or run the game.",
  nextStep: "Run from a trusted game directory. Check the default export in simwren.ts and its rules.",
};
const replayed = [
  ["replay", {}, "match.json"],
  ["retest", { "require-done": "true" }, "match.json"],
] as const;

test("a rule, bot or view that throws names its message and first project line on stderr only", async t => {
  const thrown = {
    ...failedGame,
    reason: `${failedGame.reason} The rules, a bot or a check threw at tick 1.`,
    nextStep: "Check the rules, bots and checks. Stderr shows the error.",
    tick: 1,
  };
  write("game.ts", broken + game.replace("s.hidden +", "broken() + s.hidden +"));
  for (const [args, expected] of [
    [["check"], thrown],
    [["playtest"], thrown],
    [replayed[0], failedGame],
    [replayed[1], failedGame],
  ] as const) {
    const [name, options, argument] = args;
    const failed = await call(t, name, options, argument);
    assert.deepEqual(failed.result, expected, name);
    assertDetail(failed, "game.ts");
  }
  write("game.ts", broken + game.replace("String(slot)", "broken()"));
  const drawn = run(["screenshot", "view.png", "--trace", "match.json"], 1);
  assert.deepEqual(drawn.result, failedGame);
  assertDetail(drawn, "game.ts");
  write("game.ts", game);
  write("simwren.ts", broken + entry.replace("Number(view) + 1", "broken()"));
  const bot = await call(t, "playtest");
  assert.deepEqual(bot.result, thrown);
  assertDetail(bot);
});

test("every command that loads the project names an error at its top level", async t => {
  write("simwren.ts", `${broken}${entry}\nbroken();`);
  for (const [name, options, argument] of [
    ["playtest"],
    ["sweep"],
    ["fuzz"],
    ...replayed,
    ["dev", { port: "0" }],
    ["rooms", { port: "0" }],
  ] as const) {
    const failed = await call(t, name, options, argument);
    assert.deepEqual(failed.result, failedGame, name);
    assertDetail(failed);
  }
  for (const { args, ...failed } of await startAll({ start }, [["check"], ["screenshot", "view.png"]], 1)) {
    assert.deepEqual(failed.result, failedGame, args[0]);
    assertDetail(failed);
    // The detail comes before the general failure.
    assert(failed.stderr.includes(`:1:34)\n${failedGame.reason}`), failed.stderr);
  }
});

test("check notes a game that private rooms refuse, and rooms names the setting", async t => {
  write("game.ts", game.replace(/tickMs: \d+/, "tickMs: 0"));
  const reason = "Private rooms cannot host this game. Use an integer from 1 to 2147483647 for tickMs.";
  const { result } = await call(t, "check");
  assert.deepEqual([result.ok, result.note], [true, reason]);
  assert.deepEqual((await call(t, "rooms", { port: "0" })).result, {
    ok: false,
    code: "config",
    reason,
    nextStep: "Change the setting in the game.",
  });

  write("game.ts", game.replace(/tickMs: \d+/, "$&, batch: { limit: 65, select: () => null }"));
  const batch = "Private rooms cannot host this game. Use batch.limit from 1 to 64 without inputPolicy.";
  assert.equal((await call(t, "check")).result.note, batch);
  const rooms = (await call(t, "rooms", { port: "0" })).result;
  assert.deepEqual([rooms.code, rooms.reason], ["config", batch]);
});

test("an import of a compiled name tells the author to use the .ts file", async t => {
  const deck = "export const cards: number = 52;\n";
  const hint = "End the import with .ts. Node runs ./deck.ts directly.\n";
  const importing = (name: string) => `import { cards } from "${name}";\nvoid cards;\n${game}`;
  function assertHint({ result, stderr }: { result: object; stderr: string }, name: string) {
    assert.deepEqual(result, failedGame, name);
    const missing = `Cannot find module './deck.js' imported from ./game.ts\n${hint}`;
    assert(`${stderr}\n`.includes(missing), stderr);
  }
  // The compiler accepts this name and suggests it for an import without an extension.
  const compiled = linkedFixture(t);
  compiled.write("deck.ts", deck);
  compiled.write("game.ts", importing("./deck.js"));
  assertHint(compiled.run(["check"], 1), "check");
  write("deck.ts", deck);
  write("game.ts", importing("./deck.js"));
  assertHint(run(["screenshot", "view.png"], 1), "screenshot");
  for (const [name, options] of [["playtest"], ["dev", { port: "0" }], ["rooms", { port: "0" }]] as const)
    assertHint(await call(t, name, options), name);
  write("game.ts", importing("./deck"));
  assert(`${(await call(t, "playtest")).stderr}\n`.includes(hint));
  // Without such a file the hint would be wrong.
  write("game.ts", importing("./cards.js"));
  const other = await call(t, "playtest");
  assert.match(other.stderr, /Cannot find module/);
  assert.doesNotMatch(other.stderr, /End the import/);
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

test("a host that the project cannot create names the error before the general failure", async t => {
  write(
    "simwren.ts",
    broken +
      entry.replace("export default", "const project =") +
      "\nexport default { ...project, createHost: () => broken(), createRoomHost: () => broken() };",
  );
  for (const name of ["dev", "rooms"]) {
    const failed = await call(t, name, { port: "0" });
    assert.equal(failed.result.code, "host");
    assertDetail(failed);
  }
  const failed = run(["screenshot", "view.png"], 1);
  assert.equal(failed.result.code, "screenshot");
  assertDetail(failed);
  assert(failed.stderr.includes(`:1:34)\n${failed.result.reason}`), failed.stderr);
});

test("a thrown value of any kind keeps the result, and a precise reason adds no detail", async t => {
  for (const [value, shown] of [
    ['"plain text"', "plain text"],
    ["Object.create(null)", "The project threw a value without text."],
    ['Object.assign(new Error("x"), { message: 1, stack: 2 })', "Error: 1"],
  ] as const) {
    write("simwren.ts", `${entry}\nthrow ${value};`);
    const { result, stderr } = await call(t, "playtest");
    assert.deepEqual(result, failedGame);
    assert.equal(stderr, shown);
  }
  // The SDK throws this one. Its own frames do not count as project code.
  write("simwren.ts", "export default {};");
  assert.equal((await call(t, "playtest")).stderr, "TypeError: Export a project from simwren.ts.");
  // Node cannot strip this syntax. Its stack has no frame in the file.
  write("simwren.ts", `enum A { B }\n${entry}`);
  assert.match((await call(t, "playtest")).stderr, /^SyntaxError: .*enum.*\nat \.\/simwren\.ts:1$/);
  write("simwren.ts", entry.replace("state.hidden === 1 })", "Number.NaN })"));
  const invalid = await call(t, "playtest");
  assert.match(String(invalid.result.reason), /summary\.report\.complete/);
  assert.equal(invalid.stderr, "");
  // Only a process of its own can run out of work.
  write("simwren.ts", `${entry}\nawait new Promise(() => {});`);
  const { result, stderr } = run(["playtest"], 1);
  assert.equal(result.code, "game");
  assert.match(result.reason, /import never finished/);
  assert.match(result.nextStep, /top-level await/);
  assert.doesNotMatch(stderr, /ImportStalled|^at /m);
});

/** A project of one test, so its processes can run beside those of another test. */
function processProject(t: TestContext) {
  const project = linkedFixture(t);
  project.stubCompiler();
  project.write("match.json", trace);
  return project;
}

suite("in processes of their own", { concurrency: 2 }, () => {
  test("check compiles the project, plays it and exits despite an open project handle", async t => {
    const { start, write } = linkedFixture(t);
    // The interval never ends. The timeout is finite work, which still completes after the result.
    write(
      "simwren.ts",
      `${entry}\nsetInterval(() => {}, 1000);\nsetTimeout(() => console.error("late work"), 300);`,
    );
    const checked = await start(["check"]);
    assert.deepEqual(checked.result, {
      ok: true,
      gameId: "consumer",
      ticks: 1,
      repeatable: true,
      report: { complete: true },
    });
    assert.match(checked.stderr, /project loaded/);
    assert.match(checked.stderr, /late work/);
  });

  test("check names the file and line of the first compile error", async t => {
    const { start, write } = linkedFixture(t);
    write("game.ts", `${game}\nconst wrong: number = "text";\n`);
    const line = `${game}\n`.split("\n").length;
    const { result, stderr } = await start(["check"], 1);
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

  test("a build warns about each import that the default page cannot load", async t => {
    const { start, write } = linkedFixture(t);
    write("art.ts", "export const art = 1;\nexport type Art = number;\n");
    write("files.ts", 'import { platform } from "node:os";\nexport const files = platform();\n');
    write(
      "client.ts",
      `import type { Art } from "./art.ts";
// import "./comment.ts";
import { art } from "./art.ts";
import { files } from "./files.ts";
import { bindControls } from "simwren/ui";
import * as physics from "simwren/physics";
import * as random from "simwren/random";
${client}
const text: Art = art;
console.log('import "./text.ts"', text, files, bindControls, physics, random);`,
    );
    const add = (name: string) =>
      `Add "simwren/${name}": "/simwren-${name}.js" to the import map in index.html.`;
    const { stderr } = await start(["check"]);
    assert.deepEqual(
      [...stderr.matchAll(/^Warning: The page cannot load "(.*?)", which client\.ts imports\. (.*)$/gm)].map(
        ([, name, fix]) => [name, fix],
      ),
      [
        ["simwren/ui", add("ui")],
        ["simwren/physics", add("physics")],
        [
          "simwren/random",
          "The default page has no file for this module. Remove the import. For types, use import type.",
        ],
        [
          "./files.js",
          'The module imports "node:os", which only the server has, so the host does not serve it. Move the shared code into a module without that import. For types, use import type.',
        ],
      ],
    );
    // A module with a server import stays private.
    assert.match(stderr, /every player can read them: art\.js\.$/m);
  });

  test("a rejected promise that nothing awaits fails the command that ran the rules", async t => {
    const project = processProject(t);
    const { write } = project;
    write(
      "game.ts",
      `${broken}const log = async () => broken();\n${game.replace("s.hidden +", "(void log(), 0) + s.hidden +")}`,
    );
    const commands = [["check"], ["playtest"], ["fuzz", "--runs", "3"], ["replay", "match.json"]];
    for (const { args, ...failed } of await startAll(project, commands, 1)) {
      assert.deepEqual(failed.result, failedGame, args[0]);
      assertDetail(failed, "game.ts");
    }
    write("game.ts", game);
    write("simwren.ts", `${broken}${entry}\nsetImmediate(() => broken());`);
    const hosts = [
      ["dev", "--port", "0"],
      ["rooms", "--port", "0"],
    ];
    for (const { args, ...failed } of await startAll(project, hosts, 1)) {
      assert.deepEqual(failed.result, failedGame, args[0]);
      assertDetail(failed);
    }
  });

  test("project code that ends the process cannot pass a check", async t => {
    const project = processProject(t);
    const { write } = project;
    const ended = {
      ok: false,
      code: "game",
      reason: "The process ended before the command had a result.",
      nextStep: "Check simwren.ts and its imports for process.exit or for a promise that never settles.",
    };
    write("game.ts", game.replace("s.hidden +", "process.exit(0) + s.hidden +"));
    const commands = [["check"], ["playtest"], ["fuzz"], ["replay", "match.json"]];
    for (const { args, result } of await startAll(project, commands, 1))
      assert.deepEqual(result, ended, args[0]);
    write("game.ts", `${game}\nprocess.exit(0);`);
    for (const { args, result, stderr } of await startAll(project, [["check"], ["dev", "--port", "0"]], 1)) {
      assert.deepEqual(result, ended, args[0]);
      assert.equal(stderr, `${ended.reason} ${ended.nextStep}\n`);
    }
  });

  test("an error in a timer or immediate that is already due fails the command", async t => {
    const project = processProject(t);
    const { write } = project;
    for (const late of ["setTimeout(() => broken(), 0)", "setImmediate(() => broken())"]) {
      write("game.ts", `${broken}${game.replace("s.hidden +", `(${late}, 0) + s.hidden +`)}`);
      // One run can pass by chance, because the timer phase can come before or after the immediates.
      const commands = [["check"], ["playtest"], ["playtest"], ["replay", "match.json"]];
      for (const { args, ...failed } of await startAll(project, commands, 1)) {
        assert.deepEqual(failed.result, failedGame, `${args[0]} ${late}`);
        assertDetail(failed, "game.ts");
      }
    }
  });

  test("a failed match keeps its own result and exit code despite other project errors", async t => {
    const { start, write } = processProject(t);
    const asserted = {
      ok: false,
      code: "assertion",
      reason: "Tick 1: wrong total.",
      nextStep: "Check the bots and game rules.",
      tick: 1,
    };
    const failing = entry.replace(
      "defineProject(game, {",
      text => `${text}\n  check: (_, tick) => (tick === 1 ? "wrong total" : undefined),`,
    );
    assert.notEqual(failing, entry);
    write("simwren.ts", failing);
    write(
      "game.ts",
      `${broken}const log = async () => broken();\n${game.replace("s.hidden +", "(void log(), 0) + s.hidden +")}`,
    );
    const checked = await start(["check"], 1);
    assert.deepEqual(checked.result, asserted);
    assertDetail(checked, "game.ts");
    const recorded = await start(["playtest", "--record-failure", "asserted.json"], 1);
    assert.deepEqual(recorded.result, {
      ...asserted,
      nextStep: "Inspect the private trace with inspect FILE --tick 1.",
      traceRecorded: true,
    });
    write("game.ts", game);
    // The first exit comes before the result and the second comes after it.
    for (const delay of [0, 100]) {
      write("simwren.ts", `${failing}\nsetTimeout(() => process.exit(0), ${delay});`);
      write("game.ts", game);
      assert.deepEqual((await start(["check"], 1)).result, asserted, `${delay} ms`);
    }
  });

  test("screenshot names an error that stops its host later", async t => {
    const { start, write, file } = processProject(t);
    // This browser opens a page that never loads, so only the host can end the capture.
    mkdirSync(file("node_modules/playwright-core"));
    write("node_modules/playwright-core/package.json", '{"main":"index.js"}');
    write(
      "node_modules/playwright-core/index.js",
      "exports.chromium = { launch: async () => ({ newContext: () => new Promise(() => {}), close: async () => {} }) };",
    );
    for (const late of ["setTimeout(() => broken(), 200);", "void (async () => broken())();"]) {
      write("simwren.ts", `${broken}${entry}\n${late}`);
      const failed = await start(["screenshot", "view.png"], 1);
      assert.equal(failed.result.code, "screenshot", late);
      assertDetail(failed);
    }
  });
});
