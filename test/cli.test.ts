import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Field, game, type Point } from "../examples/seed-dash/game.ts";
import { publishTrace } from "../src/trace-file.ts";
import { game as yard } from "../examples/lantern-yard/game.ts";
import { type Command, runCli } from "../src/cli/cli.ts";
import { projectCommands } from "../src/cli/project.ts";
import { capture, command, commandHere, invoke, invokeHere, temporaryTrace } from "./cli-process.ts";
import { game as projectGame, entry as packedEntry, fixture as packedProject } from "./project-fixture.ts";

/** One command with fixed results. It shows what the dispatcher does with any command. */
const stubs: Command[] = [
  {
    name: "read",
    argument: "file",
    help: "read FILE [--at INDEX]",
    options: ["at", "as"],
    run({ argument, options }) {
      if (argument === "throw") throw new Error("private detail");
      if (argument === "missing")
        return { ok: false, code: "missing", reason: "File absent.", nextStep: "Check the path." };
      return { ok: true, file: argument, at: options.get("at") };
    },
  },
];
const invokeStub = (args: string[]) => capture(() => runCli(args, stubs));

test("a new process prints help on stdout, and a usage error on stderr with exit 2", () => {
  const root = invoke(["--help"]);
  assert.deepEqual([root.status, root.stderr], [0, ""]);
  assert.match(root.stdout, /Usage: npm run --silent simwren -- /);
  const unknown = invoke(["unknown"]);
  assert.deepEqual([unknown.status, unknown.stdout], [2, ""]);
  assert.match(unknown.stderr, /^Unknown command "unknown"\. /);
});

test("root and command help work without invoking a handler", async () => {
  const registered = await invokeStub(["--help"]);
  assert.match(registered.stdout, /^ {2}read FILE \[--at INDEX\]$/m);
  const help = await invokeStub(["read", "--help", "--json"]);
  assert.equal(help.status, 0);
  assert.deepEqual(JSON.parse(help.stdout), { ok: true, help: "read FILE [--at INDEX]" });
  assert.equal(help.stderr, "");
});

test("each help and version form succeeds in text and JSON", async () => {
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  for (const form of ["--version", "-v", "version"]) {
    const text = await invokeHere([form]);
    assert.deepEqual([text.status, text.stdout, text.stderr], [0, `${version}\n`, ""]);
    assert.deepEqual(await commandHere([form]), { ok: true, version });
  }
  const root = await commandHere(["--help"]);
  assert.match(root.help, /^ {2}help \[COMMAND\]/m);
  assert.match(root.help, /^ {2}version /m);
  for (const form of ["-h", "help"]) {
    assert.deepEqual(await commandHere([form]), root);
    const text = await invokeHere([form]);
    assert.deepEqual([text.status, text.stdout, text.stderr], [0, `${root.help}\n`, ""]);
  }
  for (const name of ["read", "help", "version"]) {
    const forms: Awaited<ReturnType<typeof invokeStub>>[] = [];
    for (const args of [
      ["help", name],
      [name, "--help"],
      [name, "-h"],
    ])
      forms.push(await invokeStub([...args, "--json"]));
    for (const { status, stdout, stderr } of forms) {
      assert.deepEqual([status, stderr], [0, ""]);
      assert(JSON.parse(stdout).help.startsWith(name + " "));
      assert.equal(stdout, forms[0]?.stdout);
    }
  }
});

test("a usage error names the wrong word and suggests only one clear match", async () => {
  for (const [args, reason] of [
    [["raed", "file"], 'Unknown command "raed". Did you mean "read"?'],
    [["READ"], 'Unknown command "READ". Did you mean "read"?'],
    [["help", "raed"], 'Unknown command "raed". Did you mean "read"?'],
    [["zebra"], 'Unknown command "zebra".'],
    [["x"], 'Unknown command "x".'],
    [["--vresion"], 'Unknown option "--vresion". Did you mean "--version"?'],
    [["--token=private"], 'Unknown option "--token".'],
    [["token=private"], 'Unknown command "token".'],
    [["help", "token=private"], 'Unknown command "token".'],
    [["help", "--version"], 'Unknown command "--version". Did you mean "version"?'],
    [["--json=1"], "--json takes no value."],
    [["read", "a", "--ta=private"], 'Unknown option "--ta" for read. Did you mean "--at"?'],
    [["read", "a", "-at", "1"], 'Unknown option "-at" for read. Did you mean "--at"?'],
    [["read", "a", "--oops"], 'Unknown option "--oops" for read.'],
    // Two options are equally close.
    [["read", "a", "--ax"], 'Unknown option "--ax" for read.'],
    [["read", "a", "--help"], "Use read --help without other arguments."],
    [["help", "read", "extra"], "Unexpected arguments after help."],
    [["help", ""], "Empty argument."],
    [["-h", "read"], "Unexpected arguments after -h."],
    [["version", "extra"], "Unexpected arguments after version."],
    [["version", "--jsno"], 'Unknown option "--jsno" for version. Did you mean "--json"?'],
    [["--help", "--jsno"], 'Unknown option "--jsno" for --help. Did you mean "--json"?'],
    [["help", "read", "--jsno"], 'Unknown option "--jsno" for help. Did you mean "--json"?'],
  ] as const) {
    const result = await invokeStub([...args, "--json"]);
    assert.equal(result.status, 2);
    const failure = JSON.parse(result.stdout);
    assert.equal(failure.code, "usage");
    assert.equal(failure.reason, reason);
    assert.equal(result.stderr, `${reason} ${failure.nextStep}\n`);
  }
});

test("a usage error escapes control characters and bounds the typed word", async () => {
  const { reason } = await commandHere(["a\u001b[31m\n\u202eb"], 2);
  assert.equal(reason, 'Unknown command "a\\u{1b}[31m\\u{a}\\u{202e}b".');
  for (const word of ["x".repeat(100_000), "\u001b".repeat(1000), "--" + "😀".repeat(1000)]) {
    for (const args of [[word], ["playtest", word.startsWith("-") ? word : "--" + word]]) {
      const failure = await commandHere(args, 2);
      assert.match(failure.reason, /^Unknown (command|option) ".+…"( for playtest)?\.$/u);
      assert(failure.reason.length < 80, failure.reason);
      assert.doesNotMatch(failure.reason, /[\p{Cc}\p{Cs}]/u);
    }
  }
});

test("dispatch passes arguments to a registered handler and separates diagnostics", async () => {
  const result = await invokeStub(["--json", "read", "my file", "--at", "4"]);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, file: "my file", at: "4" });
  assert.equal(result.stderr, "");
  const plain = await invokeStub(["read", "missing"]);
  assert.equal(plain.status, 1);
  assert.equal(plain.stdout, "");
  assert.equal(plain.stderr, "File absent. Check the path.\n");
});

test("usage failures always produce one actionable JSON result and exit 2", async () => {
  for (const args of [
    [],
    ["unknown"],
    ["--unknown"],
    ["read"],
    ["read", "a", "b"],
    ["read", "a", "--oops"],
    ["read", "a", "--at"],
    ["read", "a", "--at", "--json", "2"],
    ["read", "a", "--at", "2", "--at", "3"],
  ]) {
    const result = await (args[0] === "read" ? invokeStub : invokeHere)(
      args.includes("--json") ? args : [...args, "--json"],
    );
    assert.equal(result.status, 2);
    const failure = JSON.parse(result.stdout);
    assert.equal(failure.ok, false);
    assert.equal(failure.code, "usage");
    assert.equal(failure.nextStep, "Run npm run --silent simwren -- --help for usage.");
    assert(failure.reason);
    assert.equal(result.stderr, `${failure.reason} ${failure.nextStep}\n`);
  }
});

test("an empty command reports a missing command", async () => {
  const result = await invokeHere(["", "file", "--json"]);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).reason, "Specify a command or --help.");
});

test("operation failures exit 1 without exposing exceptions", async () => {
  for (const [file, code] of [
    ["missing", "missing"],
    ["throw", "operation"],
  ] as const) {
    const result = await invokeStub(["read", file, "--json"]);
    assert.equal(result.status, 1);
    const failure = JSON.parse(result.stdout);
    assert.equal(failure.code, code);
    assert.equal(failure.ok, false);
    assert.equal(result.stderr, `${failure.reason} ${failure.nextStep}\n`);
    assert.doesNotMatch(result.stdout + result.stderr, /private detail|at .*:\d+/);
  }
});

const fixture = fileURLToPath(new URL("./fixtures/seed-dash.json", import.meta.url));
const baseline = JSON.parse(readFileSync(fixture, "utf8"));

test("the local entry lists all match commands and provides individual help", async () => {
  const root = await commandHere(["--help"]);
  assert.match(root.help, /--game.*--seed/);
  assert.match(root.help, /seed-dash.*default/);
  assert.match(root.help, /tide-call.*1–64.*harbour/);
  for (const name of ["playtest", "replay", "inspect"]) {
    const { help } = await commandHere([name, "--help"]);
    assert(help.startsWith(name + " "));
    assert(root.help.includes(help));
  }
  // Each syntax line of a command with more than one starts in the same column.
  assert.match(root.help, /^ {2}target add .*\n {2}target setup /m);
  assert.match((await commandHere(["help", "target"])).help, /^target add .*\ntarget setup /);
});

test("separate processes record a private baseline, replay it and inspect saved ticks", async t => {
  const file = temporaryTrace(t);
  const summary = { ok: true, repeatable: true, ticks: 51, winner: 0, scores: [5, 1] };
  assert.deepEqual(await commandHere(["playtest"]), summary);
  assert.deepEqual(await commandHere(["playtest", "--game", "seed-dash"]), summary);
  assert.deepEqual(command(["playtest", "--record", file]), summary);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), baseline);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  // The recorded file equals the fixture, so one replay covers both.
  assert.deepEqual(command(["replay", file]), {
    ok: true,
    ticks: 51,
    recordedRulesRevision: "1",
    rulesRevision: "1",
  });
  assert.deepEqual(command(["inspect", file, "--tick", "0"]), {
    ok: true,
    tick: 0,
    inputs: null,
    expectedState: baseline.initialState,
  });
  for (const tick of [12, 51]) {
    assert.deepEqual(await commandHere(["inspect", file, "--tick", String(tick)]), {
      ok: true,
      tick,
      ...baseline.steps[tick - 1],
    });
  }
});

test("a one-tick rule defect fails replay even when the final state agrees", async t => {
  const step = game.step.bind(game);
  const editAt = (tick: number) =>
    t.mock.method(game, "step", (state: Field, inputs: readonly (Point | null)[]) => {
      const next = step(state, inputs);
      const [bird] = next.birds;
      assert(bird);
      if (next.tick === tick) bird.score++;
      if (next.tick === tick + 1) bird.score--;
      return next;
    });
  assert.equal((await commandHere(["replay", fixture])).ticks, 51);
  const candidate = temporaryTrace(t);
  const edited = editAt(12);
  const summary = await commandHere(["playtest", "--record", candidate]);
  assert.deepEqual(summary.scores, [5, 1]);
  const changed = JSON.parse(readFileSync(candidate, "utf8"));
  assert.deepEqual(changed.steps.at(-1).expectedState, baseline.steps.at(-1).expectedState);
  const expected = structuredClone(baseline);
  expected.steps[11].expectedState.birds[0].score++;
  assert.deepEqual(changed, expected);

  const failure = await commandHere(["replay", fixture], 1);
  assert.equal(failure.code, "divergence");
  assert.equal(failure.tick, 12);
  assert.equal(failure.path, "$.birds[0].score");
  assert.deepEqual(failure.inputs, baseline.steps[11].inputs);
  assert.equal(failure.expected, 1);
  assert.equal(failure.actual, 2);
  assert.match(failure.nextStep, /--tick 12/);
  const saved = await commandHere(["inspect", fixture, "--tick", String(failure.tick)]);
  assert.deepEqual(saved, { ok: true, tick: 12, ...baseline.steps[11] });
  assert.deepEqual(saved.inputs, failure.inputs);
  assert.equal(saved.expectedState.birds[0].score, failure.expected);

  // Tick 13 has a distinct frame, so a one-step offset in the input diagnostic cannot pass.
  edited.mock.restore();
  editAt(13);
  const other = await commandHere(["replay", fixture], 1);
  assert.equal(other.tick, 13);
  assert.notDeepEqual(other.inputs, failure.inputs);
  assert.deepEqual(other.inputs, baseline.steps[12].inputs);
});

test("inspection works even when neither game module can load", () => {
  const broken = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, next) {
        if (url.includes("/examples/seed-dash/") || url.includes("/examples/tide-call/")) throw new Error("broken game");
        return next(url, context);
      }
    });
  `;
  assert.equal(command(["replay", fixture], 1, broken).code, "game");
  assert.deepEqual(command(["inspect", fixture, "--tick", "12"], 0, broken), {
    ok: true,
    tick: 12,
    ...baseline.steps[11],
  });
});

test("replay selects by gameId and preserves revision, initial and input diagnostics", async t => {
  const file = temporaryTrace(t);
  const trace = structuredClone(baseline);
  trace.rulesRevision = "old";
  writeFileSync(file, JSON.stringify({ ...trace, gameId: "unknown" }));
  assert.equal((await commandHere(["replay", file], 1)).code, "unknown-game");
  assert.deepEqual(await commandHere(["inspect", file, "--tick", "1"]), {
    ok: true,
    tick: 1,
    ...trace.steps[0],
  });
  writeFileSync(file, JSON.stringify(trace));
  assert.equal((await commandHere(["replay", file])).recordedRulesRevision, "old");

  trace.steps[0].inputs[0] = false;
  writeFileSync(file, JSON.stringify(trace));
  const input = await commandHere(["replay", file], 1);
  assert.equal(input.code, "input");
  assert.equal(input.slot, 0);
  assert.equal(input.tick, 1);
  assert.deepEqual(input.inputs, trace.steps[0].inputs);

  trace.initialState.tick = 7;
  writeFileSync(file, JSON.stringify(trace));
  const initial = await commandHere(["replay", file], 1);
  assert.equal(initial.code, "initial");
  assert.equal(initial.tick, 0);
  assert.equal(initial.inputs, null);
  assert.equal(initial.path, "$.tick");
  assert.equal(initial.expected, 7);
  assert.equal(initial.actual, 0);
});

test("replay of a trace from a restored room starts from its recorded state and says so", async t => {
  const file = temporaryTrace(t);
  // Restored progress gives the first bird two points before the first step.
  let state: Field = {
    ...game.initial(),
    birds: game.initial().birds.map((b, i) => (i ? b : { ...b, score: 2 })),
  };
  const initialState = state;
  const steps = baseline.steps.slice(0, 20).map((step: { inputs: (Point | null)[] }) => {
    state = game.step(state, step.inputs);
    return { inputs: step.inputs, expectedState: state };
  });
  const trace = { ...baseline, restored: true, initialState, steps };
  writeFileSync(file, JSON.stringify(trace));
  const result = await commandHere(["replay", file]);
  assert.equal(result.ok, true);
  assert.equal(result.restored, true);
  assert.equal(result.ticks, 20);
  assert.match(result.note, /restored saved progress/);
  // Without the mark, replay checks tick 0 against the game's initial state.
  writeFileSync(file, JSON.stringify({ ...trace, restored: undefined }));
  assert.equal((await commandHere(["replay", file], 1)).code, "initial");
  writeFileSync(file, JSON.stringify({ ...trace, restored: "yes" }));
  assert.equal((await commandHere(["replay", file], 1)).code, "trace");
});

/** Replace the rules with ones that never finish a match. */
function stall(t: TestContext) {
  return t.mock.method(game, "step", (state: Field) => ({ ...state, tick: state.tick + 1 }));
}

/** Start each match from another state. */
function destabilize(t: TestContext) {
  const { initial } = game;
  let calls = 0;
  t.mock.method(game, "initial", () => ({ ...initial(), tick: calls++ }));
}

test("playtest keeps failed matches out of the reference file", async t => {
  const file = temporaryTrace(t);
  const args = ["playtest", "--record", file];
  const stalled = stall(t);
  const failure = await commandHere(args, 1);
  assert.equal(failure.code, "budget");
  assert.equal(failure.tick, 500);
  assert.equal(existsSync(file), false);

  stalled.mock.restore();
  destabilize(t);
  const mismatch = await commandHere(args, 1);
  assert.equal(mismatch.code, "repeatability");
  assert.equal(mismatch.tick, 0);
  assert.match(mismatch.reason, /\$\.tick/);
  assert.equal(existsSync(file), false);

  // A replay mismatch must not replace the original runner failure.
  t.mock.method(game, "step", (state: Field) => state);
  const both = await commandHere(args, 1);
  assert.equal(both.code, "budget");
  assert.equal(both.tick, 500);
  assert.equal(existsSync(file), false);
});

test("failed capture saves only completed steps and preserves the original failure", async t => {
  const reference = temporaryTrace(t);
  const file = temporaryTrace(t);
  const args = ["playtest", "--record", reference, "--record-failure", file];
  stall(t);
  const failure = await commandHere(args, 1);
  assert.equal(failure.code, "budget");
  assert.equal(failure.tick, 500);
  assert.equal(failure.traceRecorded, true);
  assert(!existsSync(reference));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await commandHere(["inspect", file, "--tick", "500"])).expectedState.tick, 500);
  assert.equal((await commandHere(["replay", file])).ticks, 500);

  writeFileSync(file, "keep");
  const conflict = await commandHere(args, 1);
  assert.equal(conflict.code, "budget");
  assert.equal(conflict.tick, 500);
  assert.equal(conflict.reason, failure.reason);
  assert.equal(conflict.traceRecorded, false);
  assert.equal(conflict.traceError.code, "write");
  assert.match(conflict.nextStep, /--record-failure/);
  assert.equal(readFileSync(file, "utf8"), "keep");
  assert(!existsSync(reference));
});

const projectUrl = new URL("../src/project.ts", import.meta.url).href;
const entry = readFileSync("test/consumer/simwren.ts", "utf8").replace("simwren/project", projectUrl);

/** A project that this process runs with the SDK source. `packedProject` has the installed CLI. */
function project(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "simwren-project-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = (name: string) => join(root, name);
  const sources = new Map([
    ["game.ts", projectGame],
    ["simwren.ts", entry],
  ]);
  let cwd = "";
  function write(name: string, text: string) {
    sources.set(name, text);
    // Node loads each module path once, so every edit gets a new directory.
    cwd = mkdtempSync(file("edit-"));
    writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
    for (const [source, value] of sources) writeFileSync(join(cwd, source), value);
  }
  write("game.ts", projectGame);

  async function run(args: string[], status = 0) {
    const home = process.cwd();
    process.chdir(cwd);
    const child = await capture(() => runCli([...args, "--json"], projectCommands(), "simwren")).finally(() =>
      process.chdir(home),
    );
    assert.equal(child.status, status, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.ok, status === 0);
    if (status) assert(result.nextStep && child.stderr.includes(result.nextStep));
    return { result, stderr: child.stderr };
  }
  return { file, write, run };
}

test("the installed CLI runs each project command in its own process", t => {
  const { run, write, file, stubCompiler } = packedProject(t);
  const path = file("refused.json");
  // Node runs the source of the rules, so check needs no compiled code here. The check tests use the real compiler.
  stubCompiler();
  // The entry also logs on import, so each parsed result proves that stdout holds only JSON.
  const playing = packedEntry
    .replace("state.hidden === 1,", "state.hidden === 4,")
    .replace("maxTicks: 2", "start: () => ({ hidden: 0 }), maxTicks: 9");
  write("simwren.ts", playing.replace("() => null", "(_, tick) => (tick === 3 ? 7 : null)"));
  const facts = { ok: false, code: "input", tick: 3, slot: 1, command: "7" };
  const reason = "Tick 3: Check the invalid command from bot in slot 1: 7.";
  assert.deepEqual(run(["check"], 1).result, {
    ...facts,
    reason,
    nextStep: "Check the bots and game rules.",
  });
  assert.equal(run(["playtest", "--record-failure", path], 1).result.traceRecorded, true);
  assert.equal(run(["replay", path]).result.ticks, 2);
  assert.deepEqual(run(["inspect", path, "--tick", "2"]).result.expectedState, { hidden: 2 });
  assert.equal(run(["retest", path], 1).result.code, "config");
  assert.equal(run(["sweep", "--runs", "1"], 1).result.failures[0].tick, 3);
  assert.equal(run(["fuzz", "--runs", "1"]).result.runs, 1);

  const fail = 'function fail(): never { throw new Error("private detail"); }\n';
  write("simwren.ts", playing);
  write("game.ts", fail + projectGame.replace("s.hidden +", "(s.hidden === 2 ? fail() : s.hidden) +"));
  const { result, stderr } = run(["check"], 1);
  assert.deepEqual(result, {
    ok: false,
    code: "game",
    reason: "Cannot load or run the game. The rules, a bot or a check threw at tick 3.",
    nextStep: "Check the rules, bots and checks. Stderr shows the error.",
    tick: 3,
  });
  assert.equal(stderr.split("private detail").length, 2, stderr);
});

test("project assertion traces include tick zero or the last completed step", async t => {
  const { run, write, file } = project(t);
  for (const tick of [0, 1]) {
    const path = file(`failure-${tick}.json`);
    write(
      "simwren.ts",
      entry.replace("maxTicks:", `check: (_, tick) => tick === ${tick} ? "stop" : undefined, maxTicks:`),
    );
    const { result } = await run(["playtest", "--record-failure", path], 1);
    assert.equal(result.code, "assertion");
    assert.equal(result.tick, tick);
    assert.equal(result.reason, `Tick ${tick}: stop.`);
    assert.equal(result.traceRecorded, true);
    assert.equal((await run(["replay", path])).result.ticks, tick);
    const repeated = (await run(["retest", path], 1)).result;
    assert.equal(repeated.code, "assertion");
    assert.equal(repeated.tick, tick);
    assert(!readFileSync(path, "utf8").includes("stop"));
  }
});

/** Play two legal ticks before the fault. */
const longer = entry
  .replace("state.hidden === 1,", "state.hidden === 4,")
  .replace("maxTicks: 2", "maxTicks: 9");

test("a refused bot command names its tick, slot and short text, and its trace ends one tick earlier", async t => {
  const { run, write, file } = project(t);
  const refused = (command: string) =>
    write(
      "simwren.ts",
      longer.replace("() => null", `(_, tick) => (tick === 3 ? ${command} : null) as never`),
    );
  refused('{ sell: "x", price: NaN }');
  const command = '{"sell":"x","price":"<NaN>"}';
  const path = file("refused.json");
  const facts = { code: "input", tick: 3, slot: 1, command };
  const reason = `Tick 3: Check the invalid command from bot in slot 1: ${command}.`;
  const nextStep = "Check the bots and game rules.";
  assert.deepEqual((await run(["playtest"], 1)).result, { ok: false, ...facts, reason, nextStep });
  assert.deepEqual((await run(["playtest", "--record-failure", path], 1)).result, {
    ok: false,
    ...facts,
    reason,
    nextStep: `${nextStep} Inspect the private trace with inspect FILE --tick 2.`,
    traceRecorded: true,
  });
  assert.deepEqual((await run(["inspect", path, "--tick", "2"])).result.expectedState, { hidden: 2 });
  assert.equal((await run(["replay", path])).result.ticks, 2);

  // The text stays short, whatever the bot sends.
  refused('"\\u{1f600}".repeat(5000)');
  const long = (await run(["playtest"], 1)).result;
  assert(long.command.length <= 203 && long.command.endsWith("..."));
  assert(long.command.isWellFormed());
  assert(long.reason.length < 300);
});

test("rules, bots and checks that throw name the tick, and the trace keeps the completed steps", async t => {
  const { run, write, file } = project(t);
  const rules = projectGame.replace("s.hidden +", "(s.hidden === 2 ? fail() : s.hidden) +");
  const fail = 'function fail(): never { throw new Error("private detail"); }\n';
  // A thrown value need not be an object.
  const text = 'function fail(): never { throw "private detail"; }\n';
  const bot = longer.replace("() => null", "(_, tick) => (tick === 3 ? fail() : null)");
  const check = longer.replace(
    "maxTicks:",
    "check: (_, tick) => (tick === 3 ? fail() : undefined), maxTicks:",
  );
  for (const [name, gameText, projectText, steps] of [
    ["step", fail + rules, longer, 2],
    ["text", text + rules, longer, 2],
    ["bot", projectGame, fail + bot, 2],
    ["check", projectGame, fail + check, 3],
  ] as const) {
    write("game.ts", gameText);
    write("simwren.ts", projectText);
    const path = file(`${name}.json`);
    const expected = {
      ok: false,
      code: "game",
      reason: "Cannot load or run the game. The rules, a bot or a check threw at tick 3.",
      nextStep: "Check the rules, bots and checks. Stderr shows the error.",
      tick: 3,
    };
    const { result, stderr } = await run(["playtest", "--record-failure", path], 1);
    assert.deepEqual(result, {
      ...expected,
      nextStep: `${expected.nextStep} Inspect the private trace with inspect FILE --tick ${steps}.`,
      traceRecorded: true,
    });
    assert.equal(stderr.split("private detail").length, 2, stderr);
    assert.equal((await run(["inspect", path, "--tick", String(steps)])).result.tick, steps);
    assert.equal((await run(["inspect", path, "--tick", String(steps + 1)], 2)).result.code, "usage");
  }

  // A failed save keeps the original failure.
  const again = (await run(["playtest", "--record-failure", file("check.json")], 1)).result;
  assert.deepEqual(
    [again.code, again.tick, again.traceRecorded, again.traceError.code],
    ["game", 3, false, "write"],
  );

  // A state that a trace cannot store ends the trace one step earlier.
  write("game.ts", projectGame.replace("s.hidden +", "(s.hidden === 2 ? NaN : s.hidden) +"));
  write("simwren.ts", longer);
  const invalid = (await run(["playtest", "--record-failure", file("nan.json")], 1)).result;
  assert.deepEqual([invalid.code, invalid.tick, invalid.traceRecorded], ["game", 3, true]);
  assert.match(
    invalid.reason,
    /^Invalid trace at \$\.steps\[2\]\.expectedState\.hidden: .*numbers\. The match stopped at tick 3\.$/,
  );
  assert.equal((await run(["replay", file("nan.json")])).result.ticks, 2);
});

test("the failure flag reports a match that never started, a callback after the match and a replay mismatch", async t => {
  const { run, write, file } = project(t);
  const record = async (name: string) => (await run(["playtest", "--record-failure", file(name)], 1)).result;
  write("game.ts", projectGame.replace("({ hidden: 0 })", '{ throw new Error("no deal"); }'));
  const start = await record("start.json");
  assert.deepEqual([start.code, start.traceRecorded, "tick" in start], ["game", false, false]);
  assert.equal(start.reason, "Cannot load or run the game.");
  write("game.ts", projectGame);
  write("simwren.ts", entry.replace("maxTicks: 2", "maxTicks: -1"));
  const config = await record("config.json");
  assert.deepEqual([config.code, config.traceRecorded], ["config", false]);
  assert(!existsSync(file("start.json")) && !existsSync(file("config.json")));

  // The match itself passed, so no tick is at fault.
  write(
    "simwren.ts",
    entry
      .replace("state.hidden === 1 })", "state.missing.field })")
      .replace("report: state", "report: (state: any)"),
  );
  const report = await record("report.json");
  assert.deepEqual([report.code, report.traceRecorded, "tick" in report], ["game", true, false]);
  assert.equal((await run(["inspect", file("report.json"), "--tick", "1"])).result.tick, 1);

  write("simwren.ts", entry);
  write(
    "game.ts",
    `let count = 0;\n${projectGame.replace("s.hidden +", "0 * count++ + (count > 1 ? 5 : 0) + s.hidden +")}`,
  );
  const mismatch = await record("mismatch.json");
  assert.deepEqual([mismatch.code, mismatch.traceRecorded], ["repeatability", true]);
  assert.match(mismatch.nextStep, /variables outside the state\. Inspect .* inspect FILE --tick 1\.$/);
  assert.equal((await run(["inspect", file("mismatch.json"), "--tick", "1"])).result.tick, 1);

  // Here only a step that runs again out of order differs. The replay command passes, so nothing may suggest it.
  write(
    "simwren.ts",
    entry
      .replace("view => Number(view) + 1", "(_, tick) => (tick % 2 ? 1 : null)")
      .replace("state.hidden === 1,", "state.hidden === 8,")
      .replace("maxTicks: 2", "maxTicks: 4"),
  );
  const held = "(inputs[0] ? (last = s.hidden + 1) : last)";
  write("game.ts", `let last = 0;\n${projectGame.replace("(inputs[0] ?? 0)", held)}`);
  const repeated = await record("repeated.json");
  assert.deepEqual([repeated.code, repeated.tick, repeated.path], ["repeatability", 2, "$.hidden"]);
  assert.equal(
    repeated.reason,
    "Step 2 gave another value when it ran again after later ticks, at $.hidden.",
  );
  assert.doesNotMatch(repeated.nextStep, /replay FILE/);
  assert.equal((await run(["replay", file("repeated.json")])).result.ticks, 4);
});

test("a checkout example that throws also names the tick and saves its trace", async t => {
  const file = temporaryTrace(t);
  const step = yard.step.bind(yard);
  let calls = 0;
  const broken = t.mock.method(yard, "step", (...args: Parameters<typeof step>) => {
    if (++calls === 3) throw new Error("private detail");
    return step(...args);
  });
  const failed = await commandHere(["playtest", "--game", "lantern-yard", "--record-failure", file], 1);
  assert.deepEqual([failed.code, failed.tick, failed.traceRecorded], ["game", 3, true]);
  assert.doesNotMatch(JSON.stringify(failed), /private detail|Stderr/);
  broken.mock.restore();
  assert.equal((await commandHere(["replay", file])).ticks, 2);
});

test("sweep gives the tick, slot and command of a failed seed", async t => {
  const { run, write } = project(t);
  const seeded = longer.replace("maxTicks:", "start: () => ({ hidden: 0 }), maxTicks:");
  write("simwren.ts", seeded.replace("() => null", "(_, tick) => (tick === 3 ? 7 : null)"));
  const refused = (await run(["sweep", "--runs", "1"], 1)).result;
  const reason = "Check the invalid command from bot in slot 1: 7";
  assert.deepEqual(refused.failures, [{ seed: 1, code: "input", tick: 3, reason, slot: 1, command: "7" }]);
  assert.equal(refused.reason, `1 of 1 matches failed. Seed 1, tick 3: ${reason}.`);

  write(
    "simwren.ts",
    seeded.replace("() => null", '(_, tick) => { if (tick === 3) throw new Error("lost"); return null; }'),
  );
  const thrown = (await run(["sweep", "--runs", "1"], 1)).result;
  assert.deepEqual(thrown.failures, [{ seed: 1, code: "exception", tick: 3, reason: "lost" }]);
});

test("fuzz reports a repeatable short failure and saves it for retest", async t => {
  const { run, write, file } = project(t);
  const path = file("fuzz.json");
  const { ticks, finished } = (await run(["fuzz", "--runs=5", "--seed=7"])).result;
  assert.deepEqual((await run(["fuzz", "--runs", "5", "--seed", "7"])).result, {
    ok: true,
    gameId: "consumer",
    seed: 7,
    runs: 5,
    ticks,
    finished,
  });

  write(
    "simwren.ts",
    entry.replace("maxTicks:", `invariant: (_, tick) => tick === 1 ? "stop" : undefined, maxTicks:`),
  );
  const { result } = await run(["fuzz", "--record-failure", path], 1);
  assert.equal(result.code, "assertion");
  assert.equal(result.reason, "Tick 1: stop.");
  assert.equal(result.traceRecorded, true);
  assert.match(result.nextStep, /--seed 1 --runs 1 /);
  assert.equal("trace" in result, false);
  assert.match(result.nextStep, /retest FILE --invariant/);
  for (const mode of [[], ["--invariant"]]) {
    const repeated = (await run(["retest", path, ...mode], 1)).result;
    assert.deepEqual([repeated.code, repeated.tick], ["assertion", 1]);
  }
  assert.doesNotMatch((await run(["fuzz"], 1)).result.nextStep, /retest/);
  const conflict = (await run(["fuzz", "--record-failure", path], 1)).result;
  assert.deepEqual(
    [conflict.code, conflict.traceRecorded, conflict.traceError.code],
    ["assertion", false, "write"],
  );

  const unused = file("unused.json");
  write(
    "simwren.ts",
    entry.replace("defineProject(game,", "defineProject({ ...game, initial: () => ({ hidden: NaN }) },"),
  );
  const start = (await run(["fuzz", "--record-failure", unused], 1)).result;
  assert.deepEqual([start.code, start.tick, start.traceRecorded], ["state", 0, false]);
  assert(!existsSync(unused));

  for (const option of ["--runs=0", "--runs=1.5", "--runs=100001", "--seed=-1", "--seed=4294967296"])
    assert.equal((await run(["fuzz", option], 2)).result.code, "usage", option);
  write(
    "simwren.ts",
    `${entry.replace("export default", "const project =")}\nexport default { ...project, fuzz: undefined };`,
  );
  assert.equal((await run(["fuzz"], 1)).result.reason, "This project does not support fuzz.");
});

test("sweep names the seed that fails, and --seed repeats it in playtest, replay and retest", async t => {
  const { run, write, file } = project(t);
  for (const args of [["sweep"], ["playtest", "--seed", "3"]]) {
    const { result } = await run(args, 1);
    assert.equal(result.code, "config");
    assert.match(result.nextStep, /start\(seed\)/);
  }
  await run(["playtest", "--record", file("plain.json")]);
  for (const command of ["replay", "retest"])
    assert.equal((await run([command, file("plain.json"), "--seed=3"], 1)).result.code, "config");

  // Each seed needs one or two ticks. The rule for seed 3 fails at tick 1.
  const seeded = (check: string) =>
    entry
      .replace("state.hidden === 1,", "state.hidden % 10 === 2,")
      .replace(
        "maxTicks:",
        `start: seed => ({ hidden: seed * 10 + (seed % 2) }), check: ${check}, maxTicks:`,
      );
  const failing = seeded('state => state.hidden === 32 ? "seed three" : undefined');
  const passing = seeded("() => undefined");
  write("simwren.ts", failing);
  const failed = (await run(["sweep", "--runs", "4"], 1)).result;
  assert.deepEqual(
    [failed.code, failed.seed, failed.runs, failed.passed, failed.ticks],
    ["assertion", 1, 4, 3, { min: 1, mean: 5 / 3, max: 2 }],
  );
  assert.equal(failed.reason, "1 of 4 matches failed. Seed 3, tick 1: seed three.");
  assert.equal(failed.nextStep, "Run playtest --seed 3 --record-failure FILE.");
  assert.deepEqual(failed.failures, [{ seed: 3, code: "assertion", tick: 1, reason: "seed three" }]);

  // Follow the suggested command.
  const path = file("seeded.json");
  const recorded = (await run(["playtest", "--seed", "3", "--record-failure", path], 1)).result;
  assert.deepEqual([recorded.code, recorded.tick, recorded.traceRecorded], ["assertion", 1, true]);
  assert.equal((await run(["replay", path, "--seed", "3"])).result.ticks, 1);
  assert.equal((await run(["retest", path, "--seed", "3"], 1)).result.reason, "seed three");

  assert.equal((await run(["replay", path])).result.ticks, 1);
  assert.equal((await run(["retest", path], 1)).result.reason, "seed three");
  for (const command of ["replay", "retest"]) {
    const conflict = (await run([command, path, "--seed", "4"], 2)).result;
    assert.equal(conflict.code, "usage");
    assert.match(conflict.nextStep, /Omit --seed/);
  }

  const trace = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(trace.projectSeed, 3);
  write("simwren.ts", entry);
  for (const command of ["replay", "retest"])
    assert.equal((await run([command, path], 1)).result.code, "config");
  write("simwren.ts", entry.replace("consumer", "another-game"));
  for (const command of ["replay", "retest"])
    assert.equal((await run([command, path], 1)).result.code, "unknown-game");
  write("simwren.ts", passing.replace("seed * 10", "seed * 20"));
  assert.match((await run(["replay", path], 1)).result.nextStep, /start\(3\)/);
  assert.match((await run(["retest", path])).result.note, /start\(3\)/);
  write("simwren.ts", failing);

  const legacy = file("legacy.json");
  writeFileSync(legacy, JSON.stringify({ ...trace, projectSeed: undefined }));
  const lost = (await run(["replay", legacy], 1)).result;
  assert.deepEqual([lost.code, lost.tick, lost.path], ["initial", 0, "$.hidden"]);
  assert.match(lost.nextStep, /run replay FILE --seed N with that seed/);
  assert.match(
    (await run(["replay", legacy, "--seed", "4"], 1)).result.nextStep,
    /Check that --seed 4 is the seed/,
  );
  // The wrong start passes the assertion, so the result must say that it covers another match.
  assert.match((await run(["retest", legacy])).result.note, /run retest FILE --seed N with that seed/);
  const wrong = (await run(["retest", legacy, "--require-done"], 1)).result;
  assert.equal(wrong.code, "incomplete");
  assert.match(wrong.nextStep, /another state\. .*--seed N .*Inspect the original trace/);

  write("simwren.ts", passing);
  assert.deepEqual((await run(["retest", path, "--seed", "3"])).result, { ok: true, ticks: 1 });
  assert.deepEqual((await run(["retest", path])).result, { ok: true, ticks: 1 });
  for (const seed of [0, 4294967295]) {
    const success = file(`success-${seed}.json`);
    await run(["playtest", "--seed", String(seed), "--record", success]);
    assert.equal(JSON.parse(readFileSync(success, "utf8")).projectSeed, seed);
    await run(["replay", success]);
  }
  writeFileSync(legacy, JSON.stringify({ ...trace, restored: true }));
  assert.equal((await run(["replay", legacy], 1)).result.path, "$.projectSeed");
  for (const projectSeed of [-1, 2 ** 32, 1.5, "3", null]) {
    writeFileSync(legacy, JSON.stringify({ ...trace, projectSeed }));
    assert.equal((await run(["replay", legacy], 1)).result.path, "$.projectSeed");
  }
  write("simwren.ts", seeded('() => { throw new Error("broken check"); }'));
  const thrown = file("thrown.json");
  await run(["playtest", "--seed", "3", "--record-failure", thrown], 1);
  assert.equal(JSON.parse(readFileSync(thrown, "utf8")).projectSeed, 3);
  write("simwren.ts", passing);
  assert.equal((await run(["playtest", "--seed", "3"])).result.seed, 3);
  assert.equal("seed" in (await run(["playtest"])).result, false);
  const passed = (await run(["sweep", "--runs=2", "--seed=4294967294"])).result;
  assert.deepEqual([passed.passed, passed.report], [2, { complete: { false: 2 } }]);

  for (const option of ["--runs=0", "--runs=10001", "--runs=x", "--seed=-1", "--seed=4294967295"])
    assert.equal((await run(["sweep", option], 2)).result.code, "usage", option);
  for (const args of [["playtest"], ["replay", path], ["retest", path]])
    assert.equal((await run([...args, "--seed=1.5"], 2)).result.code, "usage");
});

test("retest --require-done checks for completion within a stalled trace", async t => {
  const { run, write, file } = project(t);
  const path = file("stall.json");
  const stalled = entry.replace("state.hidden === 1", "state.hidden === 3");
  write("simwren.ts", stalled);
  assert.equal((await run(["playtest", "--record-failure", path], 1)).result.code, "budget");
  const args = ["retest", path, "--require-done"];
  const failure = (await run(args, 1)).result;
  assert.equal(failure.code, "incomplete");
  assert.equal(failure.tick, 2);

  // Only the new rules can reach 3. The recorded states stop at 2.
  write("game.ts", projectGame.replace("s.hidden +", "s.hidden + 2 +"));
  assert.deepEqual((await run(args)).result, { ok: true, ticks: 1 });
  write("game.ts", projectGame);

  const fixed = entry.replace("maxTicks: 2", "maxTicks: 0").replace("Number(view) + 1", "99");
  for (const tick of [0, 1, 2]) {
    write("simwren.ts", fixed.replace("state.hidden === 1", `state.hidden === ${tick}`));
    assert.deepEqual((await run(args)).result, { ok: true, ticks: tick });
  }
  write(
    "simwren.ts",
    entry.replace("done:", 'check: state => state.hidden === 1 ? "failed" : undefined, done:'),
  );
  assert.equal((await run(args, 1)).result.code, "assertion");
  write("game.ts", projectGame.replace("v === 1", "v === 2"));
  assert.equal((await run(args, 1)).result.code, "input");
});

test("retest --invariant ignores the route check and needs an invariant", async t => {
  const { run, write, file } = project(t);
  const path = file("route.json");
  await run(["playtest", "--record", path]);
  const settings = (text: string) => write("simwren.ts", entry.replace("maxTicks:", `${text}, maxTicks:`));
  const route = 'check: () => "Off the route"';
  settings(`invariant: () => undefined, ${route}`);
  assert.equal((await run(["retest", path], 1)).result.reason, "Off the route");
  assert.equal((await run(["retest", path, "--require-done"], 1)).result.reason, "Off the route");
  for (const args of [["--invariant"], ["--invariant", "--require-done"]])
    assert.deepEqual((await run(["retest", path, ...args])).result, { ok: true, ticks: 1 });

  settings(route);
  for (const args of [["--invariant"], ["--invariant", "--require-done"]]) {
    const { result } = await run(["retest", path, ...args], 1);
    assert.equal(result.code, "config");
    assert.equal(result.reason, "The project has no check or invariant callback.");
    assert.match(result.nextStep, /Add an invariant callback .* without --invariant/);
  }
  assert.equal((await run(["retest", path, "--invariant=yes"], 2)).result.code, "usage");
  assert.match((await run(["retest", "--help"])).result.help, /\[--invariant\]/);

  // A restored trace is unusable with or without an invariant.
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), restored: true }));
  assert.equal(
    (await run(["retest", path, "--invariant"], 1)).result.nextStep,
    "Use a fresh playtest or fuzz trace.",
  );
});

test("older project adapters can still retest assertions without completion support", async t => {
  const { run, write, file } = project(t);
  const path = file("match.json");
  await run(["playtest", "--record", path]);
  const legacy = entry
    .replace("export default", "const project =")
    .replace("maxTicks:", "check: () => undefined, maxTicks:");
  write("simwren.ts", `${legacy}\nexport default { ...project, retestCompletion: undefined };`);
  assert.deepEqual((await run(["retest", path])).result, { ok: true, ticks: 1 });
  const failure = (await run(["retest", path, "--require-done"], 1)).result;
  assert.equal(failure.code, "config");
  assert.match(failure.reason, /--require-done/);
  // An adapter from before --invariant must not pass on its check alone.
  write("simwren.ts", `${legacy}\nexport default { ...project, retestInvariant: undefined };`);
  for (const args of [["--invariant"], ["--invariant", "--require-done"]]) {
    const { result } = await run(["retest", path, ...args], 1);
    assert.deepEqual([result.code, result.nextStep], ["config", "Update the project SDK."]);
    assert.match(result.reason, /--invariant/);
  }
});

test("retest checks recorded inputs through the failure tick after the rules change", async t => {
  const { run, write, file } = project(t);
  const checked = entry.replace(
    "done: state => state.hidden === 1",
    `done: () => false,
  check: (state, tick) => tick === 2 && state.hidden < 3 ? "too low" : undefined`,
  );
  write("simwren.ts", checked);
  const path = file("failure.json");
  const failure = (await run(["playtest", "--record-failure", path], 1)).result;
  assert.equal(failure.code, "assertion");
  assert.equal(failure.tick, 2);
  const original = readFileSync(path, "utf8");

  write(
    "simwren.ts",
    checked
      .replace("Number(view) + 1", "Number(view) + 2")
      .replace("done: () => false", "done: () => true")
      .replace("maxTicks: 2", "maxTicks: 0")
      .replace('rulesRevision: "1"', 'rulesRevision: "2"'),
  );
  const repeated = (await run(["retest", path], 1)).result;
  assert.equal(repeated.code, "assertion");
  assert.equal(repeated.tick, 2);
  assert.match(repeated.reason, /too low/);

  write("game.ts", projectGame.replace("hidden: 0", "hidden: 1"));
  assert.equal((await run(["replay", path], 1)).result.code, "initial");
  assert.equal((await run(["retest", path])).result.ticks, 2);
  assert.equal(readFileSync(path, "utf8"), original);
});

test("retest rejects missing checks, incompatible traces and invalid commands", async t => {
  const { run, write, file } = project(t);
  const path = file("match.json");
  await run(["playtest", "--record", path]);
  const trace = JSON.parse(readFileSync(path, "utf8"));
  const reject = async () => (await run(["retest", path], 1)).result;
  assert.equal((await reject()).code, "config");

  write("simwren.ts", entry.replace("maxTicks:", "check: () => undefined, maxTicks:"));
  writeFileSync(path, JSON.stringify({ ...trace, restored: true }));
  assert.equal((await reject()).code, "config");
  writeFileSync(path, JSON.stringify({ ...trace, gameId: "other" }));
  assert.equal((await reject()).code, "unknown-game");

  trace.steps[0].inputs[1] = 2;
  writeFileSync(path, JSON.stringify(trace));
  const input = await reject();
  assert.equal(input.code, "input");
  assert.equal(input.tick, 1);
  assert.equal(input.slot, 1);
  // New rules can refuse the command as the fix, for example after fuzz.
  const onPurpose =
    /new rules refuse this command on purpose.*fresh playtest, or repeat fuzz with the same --seed/;
  assert.match(input.nextStep, onPurpose);
  trace.steps[0].inputs = [1];
  writeFileSync(path, JSON.stringify(trace));
  const width = await reject();
  assert.deepEqual([width.code, width.slot], ["input", null]);
  assert.doesNotMatch(width.nextStep, onPurpose);
});

test("failure capture skips success and saves replay mismatches", async t => {
  const file = temporaryTrace(t);
  const args = ["playtest", "--record-failure", file];
  assert.deepEqual(await commandHere(args), await commandHere(["playtest"]));
  assert(!existsSync(file));
  destabilize(t);
  const mismatch = await commandHere(args, 1);
  assert.equal(mismatch.code, "repeatability");
  assert.equal(mismatch.traceRecorded, true);
  assert.equal((await commandHere(["inspect", file, "--tick", "0"])).tick, 0);
  await commandHere(["playtest", "--record-failure"], 2);
});

test("playtest refuses to overwrite a file and reports write failures", async t => {
  const file = temporaryTrace(t);
  writeFileSync(file, "keep");
  for (const target of [file, join(file, "trace.json")]) {
    assert.equal((await commandHere(["playtest", "--record", target], 1)).code, "write");
  }
  assert.equal(readFileSync(file, "utf8"), "keep");
});

test("trace commands reject absent, nonregular, malformed and unsupported files", async t => {
  const file = temporaryTrace(t);
  assert.equal((await commandHere(["replay", file], 1)).code, "read");
  assert.equal((await commandHere(["inspect", ".", "--tick", "0"], 1)).code, "read");
  if (process.platform !== "win32") {
    symlinkSync(fixture, file);
    assert.equal((await commandHere(["replay", file], 1)).code, "read");
    rmSync(file);
  }
  writeFileSync(file, '{"private":"do not disclose",');
  const invalid = await commandHere(["replay", file], 1);
  assert.equal(invalid.code, "json");
  assert.doesNotMatch(JSON.stringify(invalid), /do not disclose/);
  const badEncoding = Buffer.from(JSON.stringify(baseline));
  badEncoding[badEncoding.indexOf("seed-dash")] = 0xff;
  writeFileSync(file, badEncoding);
  assert.equal((await commandHere(["inspect", file, "--tick", "0"], 1)).code, "json");
  writeFileSync(file, JSON.stringify({ ...baseline, version: 2 }));
  const unsupported = await commandHere(["inspect", file, "--tick", "0"], 1);
  assert.equal(unsupported.code, "trace");
  assert.equal(unsupported.path, "$.version");
  assert.match(unsupported.reason, /unsupported version 2/);
  writeFileSync(file, JSON.stringify({ ...baseline, steps: [{}] }));
  assert.equal((await commandHere(["replay", file], 1)).path, "$.steps[0].inputs");
});

test("inspection requires a decimal integer within the trace", async () => {
  await commandHere(["inspect", fixture], 2);
  for (const value of ["-1", "1.5", "0x1", "1e1", "9007199254740992", "NaN"]) {
    await commandHere(["inspect", fixture, "--tick", value], 2);
  }
  assert.match((await commandHere(["inspect", fixture, "--tick", "52"], 2)).nextStep, /0 to 51/);
});

test("inspection lists the changes of one tick and the timeline of one value", async () => {
  const { steps, initialState } = baseline;
  assert.deepEqual(await commandHere(["inspect", fixture, "--tick", "0", "--changes"]), {
    ok: true,
    tick: 0,
    inputs: null,
    changes: [],
  });
  const changed = await commandHere(["inspect", fixture, "--changes", "--tick", "5"]);
  assert.deepEqual(Object.keys(changed), ["ok", "tick", "inputs", "changes"]);
  assert.deepEqual(changed.inputs, steps[4].inputs);
  assert.deepEqual(
    changed.changes.find((change: { path: string }) => change.path === "$.birds[0].score"),
    { path: "$.birds[0].score", before: 0, after: 1 },
  );

  const scores = [initialState, ...steps.map((step: { expectedState: unknown }) => step.expectedState)].map(
    state => state.birds[0].score,
  );
  const timeline = await commandHere(["inspect", fixture, "--path", "$.birds[0].score"]);
  assert.deepEqual([timeline.from, timeline.to, timeline.truncated], [0, 51, undefined]);
  assert.deepEqual(
    timeline.points.map((point: { tick: number; value: number }) => [point.tick, point.value]),
    scores.flatMap((score, tick) => (tick && score === scores[tick - 1] ? [] : [[tick, score]])),
  );
  assert.deepEqual(timeline.points[1].inputs, steps[4].inputs);
  const range = await commandHere([
    "inspect",
    fixture,
    "--path",
    "$.birds[0].score",
    "--from",
    "6",
    "--to",
    "13",
  ]);
  assert.deepEqual(
    range.points.map((point: { tick: number }) => point.tick),
    [6],
  );
});

test("inspection rejects options that do not fit together", async () => {
  const path = ["--path", "$.tick"];
  for (const args of [
    [...path, "--tick", "1"],
    [...path, "--changes"],
    ["--changes"],
    ["--tick", "1", "--from", "0"],
    ["--from", "0"],
    ["--path", "tick"],
    ["--path", "$.absent"],
    [...path, "--from", "x"],
    [...path, "--from", "2", "--to", "1"],
    [...path, "--to", "52"],
  ]) {
    assert.equal((await commandHere(["inspect", fixture, ...args], 2)).code, "usage", args.join(" "));
  }
});

test("a partial write never publishes a file or prevents a retry", async t => {
  const file = temporaryTrace(t);
  const fault = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, data, opts) => {
      write(file, data.slice(0, 10), opts);
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    };
    syncBuiltinESMExports();
  `;
  const args = ["playtest", "--record", file];
  assert.equal(command(args, 1, fault).code, "write");
  assert.deepEqual(readdirSync(dirname(file)), []);
  assert.equal((await commandHere(args)).ticks, 51);
});

test("oversize files fail before JSON parsing", async t => {
  const file = temporaryTrace(t);
  writeFileSync(file, "");
  truncateSync(file, 16 * 1024 * 1024 + 1);
  const result = await commandHere(["replay", file], 1);
  assert.equal(result.code, "read");
  assert.match(result.reason, /16 MiB/);
});

test("file names cannot add lines or terminal controls to diagnostics", async () => {
  const result = await invokeHere(["replay", "invalid\nfile\u001b[31m", "--json"]);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trimEnd().split("\n").length, 1);
  assert(!result.stderr.includes("\u001b"));
});

test("publication and inspection share the 16 MiB limit including UTF-8 and newline", async t => {
  const file = temporaryTrace(t);
  const trace = { ...baseline, steps: [], rulesRevision: "é" };
  const room = 16 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(trace) + "\n");
  trace.rulesRevision += "a".repeat(room);
  assert.throws(() => publishTrace(file, { ...trace, rulesRevision: trace.rulesRevision + "a" }), /16 MiB/);
  assert(!existsSync(file));
  publishTrace(file, trace);
  assert.equal(statSync(file).size, 16 * 1024 * 1024);
  assert.equal((await commandHere(["inspect", file, "--tick", "0"])).tick, 0);
});

test("publication preserves parent traversal after a directory link", {
  skip: process.platform === "win32",
}, t => {
  const root = mkdtempSync(join(tmpdir(), "simwren-path-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Prefer another filesystem to exercise cross-device staging. Some isolated workers
  // expose /dev/shm but deny access. Still exercise link/.. traversal on those workers.
  let parent: string;
  try {
    parent = mkdtempSync(join(process.platform === "linux" ? "/dev/shm" : root, "simwren-parent-"));
  } catch (error) {
    if (!["EACCES", "EPERM", "EROFS", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
    parent = mkdtempSync(join(root, "simwren-parent-"));
  }
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const target = mkdtempSync(join(parent, "child-"));
  symlinkSync(target, join(root, "link"), "dir");
  const output = root + "/link/../match.json";
  publishTrace(output, baseline);
  assert.deepEqual(JSON.parse(readFileSync(join(parent, "match.json"), "utf8")), baseline);
  assert(!existsSync(join(root, "match.json")));
});
