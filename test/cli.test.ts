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
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Field, game, type Point } from "../examples/seed-dash/game.ts";
import { publishTrace } from "../src/trace-file.ts";
import { command, invoke, temporaryTrace } from "./cli-process.ts";
import { entry, game as projectGame, fixture as projectFixture } from "./project-fixture.ts";

test("root and command help work in fresh processes without invoking a handler", () => {
  const root = invoke(["--help"]);
  assert.equal(root.status, 0);
  assert.match(root.stdout, /Usage: npm run --silent simwren -- /);
  const registered = invoke(["--help"], true);
  assert.match(registered.stdout, /^ {2}read FILE \[--at INDEX\]$/m);
  assert.equal(root.stderr, "");
  const help = invoke(["read", "--help", "--json"], true);
  assert.equal(help.status, 0);
  assert.deepEqual(JSON.parse(help.stdout), { ok: true, help: "read FILE [--at INDEX]" });
  assert.equal(help.stderr, "");
});

test("each help and version form succeeds in text and JSON", () => {
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  for (const form of ["--version", "-v", "version"]) {
    const text = invoke([form]);
    assert.deepEqual([text.status, text.stdout, text.stderr], [0, `${version}\n`, ""]);
    assert.deepEqual(command([form]), { ok: true, version });
  }
  const root = command(["--help"]);
  assert.match(root.help, /^ {2}help \[COMMAND\]/m);
  assert.match(root.help, /^ {2}version /m);
  for (const form of ["-h", "help"]) {
    assert.deepEqual(command([form]), root);
    const text = invoke([form]);
    assert.deepEqual([text.status, text.stdout, text.stderr], [0, `${root.help}\n`, ""]);
  }
  for (const name of ["read", "help", "version"]) {
    const forms = [
      ["help", name],
      [name, "--help"],
      [name, "-h"],
    ].map(args => invoke([...args, "--json"], true));
    for (const { status, stdout, stderr } of forms) {
      assert.deepEqual([status, stderr], [0, ""]);
      assert(JSON.parse(stdout).help.startsWith(name + " "));
      assert.equal(stdout, forms[0]?.stdout);
    }
  }
});

test("a usage error names the wrong word and suggests only one clear match", () => {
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
    const result = invoke([...args, "--json"], true);
    assert.equal(result.status, 2);
    const failure = JSON.parse(result.stdout);
    assert.equal(failure.code, "usage");
    assert.equal(failure.reason, reason);
    assert.equal(result.stderr, `${reason} ${failure.nextStep}\n`);
  }
});

test("a usage error escapes control characters and bounds the typed word", () => {
  const { reason } = command(["a\u001b[31m\n\u202eb"], 2);
  assert.equal(reason, 'Unknown command "a\\u{1b}[31m\\u{a}\\u{202e}b".');
  for (const word of ["x".repeat(100_000), "\u001b".repeat(1000), "--" + "😀".repeat(1000)]) {
    for (const args of [[word], ["playtest", word.startsWith("-") ? word : "--" + word]]) {
      const failure = command(args, 2);
      assert.match(failure.reason, /^Unknown (command|option) ".+…"( for playtest)?\.$/u);
      assert(failure.reason.length < 80, failure.reason);
      assert.doesNotMatch(failure.reason, /[\p{Cc}\p{Cs}]/u);
    }
  }
});

test("dispatch passes arguments to a registered handler and separates diagnostics", () => {
  const result = invoke(["--json", "read", "my file", "--at", "4"], true);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, file: "my file", at: "4" });
  assert.equal(result.stderr, "");
  const plain = invoke(["read", "missing"], true);
  assert.equal(plain.status, 1);
  assert.equal(plain.stdout, "");
  assert.equal(plain.stderr, "File absent. Check the path.\n");
});

test("usage failures always produce one actionable JSON result and exit 2", () => {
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
    const result = invoke(args.includes("--json") ? args : [...args, "--json"], args[0] === "read");
    assert.equal(result.status, 2);
    const failure = JSON.parse(result.stdout);
    assert.equal(failure.ok, false);
    assert.equal(failure.code, "usage");
    assert.equal(failure.nextStep, "Run npm run --silent simwren -- --help for usage.");
    assert(failure.reason);
    assert.equal(result.stderr, `${failure.reason} ${failure.nextStep}\n`);
  }
});

test("an empty command reports a missing command", () => {
  const result = invoke(["", "file", "--json"]);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).reason, "Specify a command or --help.");
});

test("operation failures exit 1 without exposing exceptions", () => {
  for (const [file, code] of [
    ["missing", "missing"],
    ["throw", "operation"],
  ] as const) {
    const result = invoke(["read", file, "--json"], true);
    assert.equal(result.status, 1);
    const failure = JSON.parse(result.stdout);
    assert.equal(failure.code, code);
    assert.equal(failure.ok, false);
    assert.equal(result.stderr, `${failure.reason} ${failure.nextStep}\n`);
    assert.doesNotMatch(result.stdout + result.stderr, /private detail|at .*:\d+/);
  }
});

const gameUrl = new URL("../examples/seed-dash/game.ts", import.meta.url);
const fixture = fileURLToPath(new URL("./fixtures/seed-dash.json", import.meta.url));
const baseline = JSON.parse(readFileSync(fixture, "utf8"));

test("the local entry lists all match commands and provides individual help", () => {
  const root = command(["--help"]);
  assert.match(root.help, /--game.*--seed/);
  assert.match(root.help, /seed-dash.*default/);
  assert.match(root.help, /tide-call.*1–64.*harbour/);
  for (const name of ["playtest", "replay", "inspect"]) {
    const { help } = command([name, "--help"]);
    assert(help.startsWith(name + " "));
    assert(root.help.includes(help));
  }
});

test("separate processes record a private baseline, replay it and inspect saved ticks", t => {
  const file = temporaryTrace(t);
  const summary = { ok: true, repeatable: true, ticks: 51, winner: 0, scores: [5, 1] };
  assert.deepEqual(command(["playtest"]), summary);
  assert.deepEqual(command(["playtest", "--game", "seed-dash"]), summary);
  assert.deepEqual(command(["playtest", "--record", file]), summary);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), baseline);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  for (const path of [file, fixture]) {
    assert.deepEqual(command(["replay", path]), {
      ok: true,
      ticks: 51,
      recordedRulesRevision: "1",
      rulesRevision: "1",
    });
  }
  assert.deepEqual(command(["inspect", file, "--tick", "0"]), {
    ok: true,
    tick: 0,
    inputs: null,
    expectedState: baseline.initialState,
  });
  for (const tick of [12, 51]) {
    assert.deepEqual(command(["inspect", file, "--tick", String(tick)]), {
      ok: true,
      tick,
      ...baseline.steps[tick - 1],
    });
  }
});

test("a one-tick rule defect fails replay even when the final state agrees", t => {
  const editAt = (tick: number) => `
    import { game } from "${gameUrl}";
    const step = game.step.bind(game);
    game.step = (state, inputs) => {
      const next = step(state, inputs);
      if (next.tick === ${tick}) next.birds[0].score++;
      if (next.tick === ${tick + 1}) next.birds[0].score--;
      return next;
    };
  `;
  const edited = editAt(12);
  assert.equal(command(["replay", fixture]).ticks, 51);
  const candidate = temporaryTrace(t);
  const summary = command(["playtest", "--record", candidate], 0, edited);
  assert.deepEqual(summary.scores, [5, 1]);
  const changed = JSON.parse(readFileSync(candidate, "utf8"));
  assert.deepEqual(changed.steps.at(-1).expectedState, baseline.steps.at(-1).expectedState);
  const expected = structuredClone(baseline);
  expected.steps[11].expectedState.birds[0].score++;
  assert.deepEqual(changed, expected);

  const failure = command(["replay", fixture], 1, edited);
  assert.equal(failure.code, "divergence");
  assert.equal(failure.tick, 12);
  assert.equal(failure.path, "$.birds[0].score");
  assert.deepEqual(failure.inputs, baseline.steps[11].inputs);
  assert.equal(failure.expected, 1);
  assert.equal(failure.actual, 2);
  assert.match(failure.nextStep, /--tick 12/);
  const saved = command(["inspect", fixture, "--tick", String(failure.tick)]);
  assert.deepEqual(saved, { ok: true, tick: 12, ...baseline.steps[11] });
  assert.deepEqual(saved.inputs, failure.inputs);
  assert.equal(saved.expectedState.birds[0].score, failure.expected);

  // Tick 13 has a distinct frame, so a one-step offset in the input diagnostic cannot pass.
  const other = command(["replay", fixture], 1, editAt(13));
  assert.equal(other.tick, 13);
  assert.notDeepEqual(other.inputs, failure.inputs);
  assert.deepEqual(other.inputs, baseline.steps[12].inputs);
});

test("inspection works even when neither game module can load", t => {
  const file = temporaryTrace(t);
  command(["playtest", "--game", "tide-call", "--record", file]);
  const trace = JSON.parse(readFileSync(file, "utf8"));
  const broken = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, next) {
        if (url.includes("/examples/seed-dash/") || url.includes("/examples/tide-call/")) throw new Error("broken game");
        return next(url, context);
      }
    });
  `;
  assert.equal(command(["replay", file], 1, broken).code, "game");
  assert.deepEqual(command(["inspect", file, "--tick", "1"], 0, broken), {
    ok: true,
    tick: 1,
    ...trace.steps[0],
  });
  assert.equal(command(["replay", fixture], 1, broken).code, "game");
  assert.deepEqual(command(["inspect", fixture, "--tick", "12"], 0, broken), {
    ok: true,
    tick: 12,
    ...baseline.steps[11],
  });
});

test("replay selects by gameId and preserves revision, initial and input diagnostics", t => {
  const file = temporaryTrace(t);
  const trace = structuredClone(baseline);
  trace.rulesRevision = "old";
  writeFileSync(file, JSON.stringify({ ...trace, gameId: "unknown" }));
  assert.equal(command(["replay", file], 1).code, "unknown-game");
  assert.deepEqual(command(["inspect", file, "--tick", "1"]), { ok: true, tick: 1, ...trace.steps[0] });
  writeFileSync(file, JSON.stringify(trace));
  assert.equal(command(["replay", file]).recordedRulesRevision, "old");

  trace.steps[0].inputs[0] = false;
  writeFileSync(file, JSON.stringify(trace));
  const input = command(["replay", file], 1);
  assert.equal(input.code, "input");
  assert.equal(input.slot, 0);
  assert.equal(input.tick, 1);
  assert.deepEqual(input.inputs, trace.steps[0].inputs);

  trace.initialState.tick = 7;
  writeFileSync(file, JSON.stringify(trace));
  const initial = command(["replay", file], 1);
  assert.equal(initial.code, "initial");
  assert.equal(initial.tick, 0);
  assert.equal(initial.inputs, null);
  assert.equal(initial.path, "$.tick");
  assert.equal(initial.expected, 7);
  assert.equal(initial.actual, 0);
});

test("replay of a trace from a restored room starts from its recorded state and says so", t => {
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
  const result = command(["replay", file]);
  assert.equal(result.ok, true);
  assert.equal(result.restored, true);
  assert.equal(result.ticks, 20);
  assert.match(result.note, /restored saved progress/);
  // Without the mark, replay checks tick 0 against the game's initial state.
  writeFileSync(file, JSON.stringify({ ...trace, restored: undefined }));
  assert.equal(command(["replay", file], 1).code, "initial");
  writeFileSync(file, JSON.stringify({ ...trace, restored: "yes" }));
  assert.equal(command(["replay", file], 1).code, "trace");
});

test("playtest keeps failed matches out of the reference file", t => {
  const file = temporaryTrace(t);
  const args = ["playtest", "--record", file];
  const stalled = `
    import { game } from "${gameUrl}";
    game.step = state => ({ ...state, tick: state.tick + 1 });
  `;
  const failure = command(args, 1, stalled);
  assert.equal(failure.code, "budget");
  assert.equal(failure.tick, 500);
  assert.equal(existsSync(file), false);

  const unstable = `
    import { game } from "${gameUrl}";
    const initial = game.initial;
    let calls = 0;
    game.initial = () => ({ ...initial(), tick: calls++ });
  `;
  const mismatch = command(args, 1, unstable);
  assert.equal(mismatch.code, "repeatability");
  assert.equal(mismatch.tick, 0);
  assert.match(mismatch.reason, /\$\.tick/);
  assert.equal(existsSync(file), false);

  // A replay mismatch must not replace the original runner failure.
  const both = command(args, 1, unstable + "game.step = state => state;");
  assert.equal(both.code, "budget");
  assert.equal(both.tick, 500);
  assert.equal(existsSync(file), false);
});

test("failed capture saves only completed steps and preserves the original failure", t => {
  const reference = temporaryTrace(t);
  const file = temporaryTrace(t);
  const args = ["playtest", "--record", reference, "--record-failure", file];
  const stalled = `
    import { game } from "${gameUrl}";
    game.step = state => ({ ...state, tick: state.tick + 1 });
  `;
  const failure = command(args, 1, stalled);
  assert.equal(failure.code, "budget");
  assert.equal(failure.tick, 500);
  assert.equal(failure.traceRecorded, true);
  assert(!existsSync(reference));
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(command(["inspect", file, "--tick", "500"]).expectedState.tick, 500);
  assert.equal(command(["replay", file], 0, stalled).ticks, 500);

  writeFileSync(file, "keep");
  const conflict = command(args, 1, stalled);
  assert.equal(conflict.code, "budget");
  assert.equal(conflict.tick, 500);
  assert.equal(conflict.reason, failure.reason);
  assert.equal(conflict.traceRecorded, false);
  assert.equal(conflict.traceError.code, "write");
  assert.match(conflict.nextStep, /--record-failure/);
  assert.equal(readFileSync(file, "utf8"), "keep");
  assert(!existsSync(reference));
});

test("project assertion traces include tick zero or the last completed step", t => {
  const { run, write, file } = projectFixture(t);
  for (const tick of [0, 1]) {
    const path = file(`failure-${tick}.json`);
    write(
      "simwren.ts",
      entry.replace("maxTicks:", `check: (_, tick) => tick === ${tick} ? "stop" : undefined, maxTicks:`),
    );
    const { result } = run(["playtest", "--record-failure", path], 1);
    assert.equal(result.code, "assertion");
    assert.equal(result.tick, tick);
    assert.equal(result.reason, `Tick ${tick}: stop.`);
    assert.equal(result.traceRecorded, true);
    assert.equal(run(["replay", path]).result.ticks, tick);
    const repeated = run(["retest", path], 1).result;
    assert.equal(repeated.code, "assertion");
    assert.equal(repeated.tick, tick);
    assert(!readFileSync(path, "utf8").includes("stop"));
  }
});

/** Play two legal ticks before the fault. */
const longer = entry
  .replace("state.hidden === 1,", "state.hidden === 4,")
  .replace("maxTicks: 2", "maxTicks: 9");

test("a refused bot command names its tick, slot and short text, and its trace ends one tick earlier", t => {
  const { run, write, file } = projectFixture(t);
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
  assert.deepEqual(run(["check"], 1).result, { ok: false, ...facts, reason, nextStep });
  assert.deepEqual(run(["playtest"], 1).result, { ok: false, ...facts, reason, nextStep });
  assert.deepEqual(run(["playtest", "--record-failure", path], 1).result, {
    ok: false,
    ...facts,
    reason,
    nextStep: `${nextStep} Inspect the private trace with inspect FILE --tick 2.`,
    traceRecorded: true,
  });
  assert.deepEqual(run(["inspect", path, "--tick", "2"]).result.expectedState, { hidden: 2 });
  assert.equal(run(["replay", path]).result.ticks, 2);

  // The text stays short, whatever the bot sends.
  refused('"\\u{1f600}".repeat(5000)');
  const long = run(["check"], 1).result;
  assert(long.command.length <= 203 && long.command.endsWith("..."));
  assert(long.command.isWellFormed());
  assert(long.reason.length < 300);
});

test("rules, bots and checks that throw name the tick, and the trace keeps the completed steps", t => {
  const { run, write, file } = projectFixture(t);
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
    assert.deepEqual(run(["check"], 1).result, expected, name);
    const { result, stderr } = run(["playtest", "--record-failure", path], 1);
    assert.deepEqual(result, {
      ...expected,
      nextStep: `${expected.nextStep} Inspect the private trace with inspect FILE --tick ${steps}.`,
      traceRecorded: true,
    });
    assert.equal(stderr.split("private detail").length, 2, stderr);
    assert.equal(run(["inspect", path, "--tick", String(steps)]).result.tick, steps);
    assert.equal(run(["inspect", path, "--tick", String(steps + 1)], 2).result.code, "usage");
  }

  // A failed save keeps the original failure.
  const again = run(["playtest", "--record-failure", file("check.json")], 1).result;
  assert.deepEqual(
    [again.code, again.tick, again.traceRecorded, again.traceError.code],
    ["game", 3, false, "write"],
  );

  // A state that a trace cannot store ends the trace one step earlier.
  write("game.ts", projectGame.replace("s.hidden +", "(s.hidden === 2 ? NaN : s.hidden) +"));
  write("simwren.ts", longer);
  const invalid = run(["playtest", "--record-failure", file("nan.json")], 1).result;
  assert.deepEqual([invalid.code, invalid.tick, invalid.traceRecorded], ["game", 3, true]);
  assert.match(
    invalid.reason,
    /^Invalid trace at \$\.steps\[2\]\.expectedState\.hidden: .*numbers\. The match stopped at tick 3\.$/,
  );
  assert.equal(run(["replay", file("nan.json")]).result.ticks, 2);
});

test("the failure flag reports a match that never started, a callback after the match and a replay mismatch", t => {
  const { run, write, file } = projectFixture(t);
  const record = (name: string) => run(["playtest", "--record-failure", file(name)], 1).result;
  write("game.ts", projectGame.replace("({ hidden: 0 })", '{ throw new Error("no deal"); }'));
  const start = record("start.json");
  assert.deepEqual([start.code, start.traceRecorded, "tick" in start], ["game", false, false]);
  assert.equal(start.reason, "Cannot load or run the game.");
  write("game.ts", projectGame);
  write("simwren.ts", entry.replace("maxTicks: 2", "maxTicks: -1"));
  const config = record("config.json");
  assert.deepEqual([config.code, config.traceRecorded], ["config", false]);
  assert(!existsSync(file("start.json")) && !existsSync(file("config.json")));

  // The match itself passed, so no tick is at fault.
  write(
    "simwren.ts",
    entry
      .replace("state.hidden === 1 })", "state.missing.field })")
      .replace("report: state", "report: (state: any)"),
  );
  const report = record("report.json");
  assert.deepEqual([report.code, report.traceRecorded, "tick" in report], ["game", true, false]);
  assert.equal(run(["inspect", file("report.json"), "--tick", "1"]).result.tick, 1);

  write("simwren.ts", entry);
  write(
    "game.ts",
    `let count = 0;\n${projectGame.replace("s.hidden +", "0 * count++ + (count > 1 ? 5 : 0) + s.hidden +")}`,
  );
  const mismatch = record("mismatch.json");
  assert.deepEqual([mismatch.code, mismatch.traceRecorded], ["repeatability", true]);
  assert.match(mismatch.nextStep, /replay FILE/);
  assert.equal(run(["inspect", file("mismatch.json"), "--tick", "1"]).result.tick, 1);
});

test("a checkout example that throws also names the tick and saves its trace", t => {
  const file = temporaryTrace(t);
  const preload = `
    import { game } from "${new URL("../examples/lantern-yard/game.ts", import.meta.url)}";
    const { step } = game;
    let calls = 0;
    game.step = (...args) => {
      if (++calls === 3) throw new Error("private detail");
      return step.apply(game, args);
    };
  `;
  const failed = command(["playtest", "--game", "lantern-yard", "--record-failure", file], 1, preload);
  assert.deepEqual([failed.code, failed.tick, failed.traceRecorded], ["game", 3, true]);
  assert.doesNotMatch(JSON.stringify(failed), /private detail|Stderr/);
  assert.equal(command(["replay", file]).ticks, 2);
});

test("sweep gives the tick, slot and command of a failed seed", t => {
  const { run, write } = projectFixture(t);
  const seeded = longer.replace("maxTicks:", "start: () => ({ hidden: 0 }), maxTicks:");
  write("simwren.ts", seeded.replace("() => null", "(_, tick) => (tick === 3 ? 7 : null)"));
  const refused = run(["sweep", "--runs", "1"], 1).result;
  const reason = "Check the invalid command from bot in slot 1: 7";
  assert.deepEqual(refused.failures, [{ seed: 1, code: "input", tick: 3, reason, slot: 1, command: "7" }]);
  assert.equal(refused.reason, `1 of 1 matches failed. Seed 1, tick 3: ${reason}.`);

  write(
    "simwren.ts",
    seeded.replace("() => null", '(_, tick) => { if (tick === 3) throw new Error("lost"); return null; }'),
  );
  const thrown = run(["sweep", "--runs", "1"], 1).result;
  assert.deepEqual(thrown.failures, [{ seed: 1, code: "exception", tick: 3, reason: "lost" }]);
});

test("fuzz reports a repeatable short failure and saves it for retest", t => {
  const { run, write, file } = projectFixture(t);
  const path = file("fuzz.json");
  assert.deepEqual(run(["fuzz", "--runs", "5", "--seed", "7"]).result, {
    ok: true,
    gameId: "consumer",
    seed: 7,
    runs: 5,
    ticks: run(["fuzz", "--runs=5", "--seed=7"]).result.ticks,
    finished: run(["fuzz", "--runs=5", "--seed=7"]).result.finished,
  });

  write(
    "simwren.ts",
    entry.replace("maxTicks:", `invariant: (_, tick) => tick === 1 ? "stop" : undefined, maxTicks:`),
  );
  const { result } = run(["fuzz", "--record-failure", path], 1);
  assert.equal(result.code, "assertion");
  assert.equal(result.reason, "Tick 1: stop.");
  assert.equal(result.traceRecorded, true);
  assert.match(result.nextStep, /--seed 1 --runs 1 /);
  assert.equal("trace" in result, false);
  assert.match(result.nextStep, /retest FILE --invariant/);
  for (const mode of [[], ["--invariant"]]) {
    const repeated = run(["retest", path, ...mode], 1).result;
    assert.deepEqual([repeated.code, repeated.tick], ["assertion", 1]);
  }
  assert.doesNotMatch(run(["fuzz"], 1).result.nextStep, /retest/);
  const conflict = run(["fuzz", "--record-failure", path], 1).result;
  assert.deepEqual(
    [conflict.code, conflict.traceRecorded, conflict.traceError.code],
    ["assertion", false, "write"],
  );

  const unused = file("unused.json");
  write(
    "simwren.ts",
    entry.replace("defineProject(game,", "defineProject({ ...game, initial: () => ({ hidden: NaN }) },"),
  );
  const start = run(["fuzz", "--record-failure", unused], 1).result;
  assert.deepEqual([start.code, start.tick, start.traceRecorded], ["state", 0, false]);
  assert(!existsSync(unused));

  for (const option of ["--runs=0", "--runs=1.5", "--runs=100001", "--seed=-1", "--seed=4294967296"])
    assert.equal(run(["fuzz", option], 2).result.code, "usage", option);
  write(
    "simwren.ts",
    `${entry.replace("export default", "const project =")}\nexport default { ...project, fuzz: undefined };`,
  );
  assert.equal(run(["fuzz"], 1).result.reason, "This project does not support fuzz.");
});

test("sweep names the seed that fails, and --seed repeats it in playtest, replay and retest", t => {
  const { run, write, file } = projectFixture(t);
  for (const args of [["sweep"], ["playtest", "--seed", "3"]]) {
    const { result } = run(args, 1);
    assert.equal(result.code, "config");
    assert.match(result.nextStep, /start\(seed\)/);
  }
  run(["playtest", "--record", file("plain.json")]);
  for (const command of ["replay", "retest"])
    assert.equal(run([command, "plain.json", "--seed=3"], 1).result.code, "config");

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
  const failed = run(["sweep", "--runs", "4"], 1).result;
  assert.deepEqual(
    [failed.code, failed.seed, failed.runs, failed.passed, failed.ticks],
    ["assertion", 1, 4, 3, { min: 1, mean: 5 / 3, max: 2 }],
  );
  assert.equal(failed.reason, "1 of 4 matches failed. Seed 3, tick 1: seed three.");
  assert.equal(failed.nextStep, "Run playtest --seed 3 --record-failure FILE.");
  assert.deepEqual(failed.failures, [{ seed: 3, code: "assertion", tick: 1, reason: "seed three" }]);

  // Follow the suggested command.
  const path = file("seeded.json");
  const recorded = run(["playtest", "--seed", "3", "--record-failure", path], 1).result;
  assert.deepEqual([recorded.code, recorded.tick, recorded.traceRecorded], ["assertion", 1, true]);
  assert.equal(run(["replay", path, "--seed", "3"]).result.ticks, 1);
  assert.equal(run(["retest", path, "--seed", "3"], 1).result.reason, "seed three");

  const lost = run(["replay", path], 1).result;
  assert.deepEqual([lost.code, lost.tick, lost.path], ["initial", 0, "$.hidden"]);
  assert.match(lost.nextStep, /run replay FILE --seed N with that seed/);
  assert.match(run(["replay", path, "--seed", "4"], 1).result.nextStep, /Check that --seed 4 is the seed/);
  // The wrong start passes the assertion, so the result must say that it covers another match.
  assert.match(run(["retest", path]).result.note, /run retest FILE --seed N with that seed/);
  const wrong = run(["retest", path, "--require-done"], 1).result;
  assert.equal(wrong.code, "incomplete");
  assert.match(wrong.nextStep, /another state\. .*--seed N .*Inspect the original trace/);

  write("simwren.ts", passing);
  assert.deepEqual(run(["retest", path, "--seed", "3"]).result, { ok: true, ticks: 1 });
  assert.equal(run(["playtest", "--seed", "3"]).result.seed, 3);
  assert.equal("seed" in run(["playtest"]).result, false);
  const passed = run(["sweep", "--runs=2", "--seed=4294967294"]).result;
  assert.deepEqual([passed.passed, passed.report], [2, { complete: { false: 2 } }]);

  for (const option of ["--runs=0", "--runs=10001", "--runs=x", "--seed=-1", "--seed=4294967295"])
    assert.equal(run(["sweep", option], 2).result.code, "usage", option);
  for (const args of [["playtest"], ["replay", path], ["retest", path]])
    assert.equal(run([...args, "--seed=1.5"], 2).result.code, "usage");
});

test("retest --require-done checks for completion within a stalled trace", t => {
  const { run, write, file } = projectFixture(t);
  const path = file("stall.json");
  const stalled = entry.replace("state.hidden === 1", "state.hidden === 3");
  write("simwren.ts", stalled);
  assert.equal(run(["playtest", "--record-failure", path], 1).result.code, "budget");
  const args = ["retest", path, "--require-done"];
  const failure = run(args, 1).result;
  assert.equal(failure.code, "incomplete");
  assert.equal(failure.tick, 2);

  // Only the new rules can reach 3. The recorded states stop at 2.
  write("game.ts", projectGame.replace("s.hidden +", "s.hidden + 2 +"));
  assert.deepEqual(run(args).result, { ok: true, ticks: 1 });
  write("game.ts", projectGame);

  const fixed = entry.replace("maxTicks: 2", "maxTicks: 0").replace("Number(view) + 1", "99");
  for (const tick of [0, 1, 2]) {
    write("simwren.ts", fixed.replace("state.hidden === 1", `state.hidden === ${tick}`));
    assert.deepEqual(run(args).result, { ok: true, ticks: tick });
  }
  write(
    "simwren.ts",
    entry.replace("done:", 'check: state => state.hidden === 1 ? "failed" : undefined, done:'),
  );
  assert.equal(run(args, 1).result.code, "assertion");
  write("game.ts", projectGame.replace("v === 1", "v === 2"));
  assert.equal(run(args, 1).result.code, "input");
});

test("retest --invariant ignores the route check and needs an invariant", t => {
  const { run, write, file } = projectFixture(t);
  const path = file("route.json");
  run(["playtest", "--record", path]);
  const settings = (text: string) => write("simwren.ts", entry.replace("maxTicks:", `${text}, maxTicks:`));
  const route = 'check: () => "Off the route"';
  settings(`invariant: () => undefined, ${route}`);
  assert.equal(run(["retest", path], 1).result.reason, "Off the route");
  assert.equal(run(["retest", path, "--require-done"], 1).result.reason, "Off the route");
  for (const args of [["--invariant"], ["--invariant", "--require-done"]])
    assert.deepEqual(run(["retest", path, ...args]).result, { ok: true, ticks: 1 });

  settings(route);
  for (const args of [["--invariant"], ["--invariant", "--require-done"]]) {
    const { result } = run(["retest", path, ...args], 1);
    assert.equal(result.code, "config");
    assert.equal(result.reason, "The project has no check or invariant callback.");
    assert.match(result.nextStep, /Add an invariant callback .* without --invariant/);
  }
  assert.equal(run(["retest", path, "--invariant=yes"], 2).result.code, "usage");
  assert.match(run(["retest", "--help"]).result.help, /\[--invariant\]/);

  // A restored trace is unusable with or without an invariant.
  write("route.json", JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), restored: true }));
  assert.equal(
    run(["retest", path, "--invariant"], 1).result.nextStep,
    "Use a fresh playtest or fuzz trace.",
  );
});

test("older project adapters can still retest assertions without completion support", t => {
  const { run, write, file } = projectFixture(t);
  const path = file("match.json");
  run(["playtest", "--record", path]);
  const legacy = entry
    .replace("export default", "const project =")
    .replace("maxTicks:", "check: () => undefined, maxTicks:");
  write("simwren.ts", `${legacy}\nexport default { ...project, retestCompletion: undefined };`);
  assert.deepEqual(run(["retest", path]).result, { ok: true, ticks: 1 });
  const failure = run(["retest", path, "--require-done"], 1).result;
  assert.equal(failure.code, "config");
  assert.match(failure.reason, /--require-done/);
  // An adapter from before --invariant must not pass on its check alone.
  write("simwren.ts", `${legacy}\nexport default { ...project, retestInvariant: undefined };`);
  for (const args of [["--invariant"], ["--invariant", "--require-done"]]) {
    const { result } = run(["retest", path, ...args], 1);
    assert.deepEqual([result.code, result.nextStep], ["config", "Update the project SDK."]);
    assert.match(result.reason, /--invariant/);
  }
});

test("retest checks recorded inputs through the failure tick after the rules change", t => {
  const { run, write, file } = projectFixture(t);
  const project = entry.replace(
    "done: state => state.hidden === 1",
    `done: () => false,
  check: (state, tick) => tick === 2 && state.hidden < 3 ? "too low" : undefined`,
  );
  write("simwren.ts", project);
  const path = file("failure.json");
  const failure = run(["playtest", "--record-failure", path], 1).result;
  assert.equal(failure.code, "assertion");
  assert.equal(failure.tick, 2);
  const original = readFileSync(path, "utf8");

  write(
    "simwren.ts",
    project
      .replace("Number(view) + 1", "Number(view) + 2")
      .replace("done: () => false", "done: () => true")
      .replace("maxTicks: 2", "maxTicks: 0")
      .replace('rulesRevision: "1"', 'rulesRevision: "2"'),
  );
  const repeated = run(["retest", path], 1).result;
  assert.equal(repeated.code, "assertion");
  assert.equal(repeated.tick, 2);
  assert.match(repeated.reason, /too low/);

  write("game.ts", projectGame.replace("hidden: 0", "hidden: 1"));
  assert.equal(run(["replay", path], 1).result.code, "initial");
  assert.equal(run(["retest", path]).result.ticks, 2);
  assert.equal(readFileSync(path, "utf8"), original);
});

test("retest rejects missing checks, incompatible traces and invalid commands", t => {
  const { run, write, file } = projectFixture(t);
  const path = file("match.json");
  run(["playtest", "--record", path]);
  const trace = JSON.parse(readFileSync(path, "utf8"));
  const reject = () => run(["retest", path], 1).result;
  assert.equal(reject().code, "config");

  write("simwren.ts", entry.replace("maxTicks:", "check: () => undefined, maxTicks:"));
  write("match.json", JSON.stringify({ ...trace, restored: true }));
  assert.equal(reject().code, "config");
  write("match.json", JSON.stringify({ ...trace, gameId: "other" }));
  assert.equal(reject().code, "unknown-game");

  trace.steps[0].inputs[1] = 2;
  write("match.json", JSON.stringify(trace));
  const input = reject();
  assert.equal(input.code, "input");
  assert.equal(input.tick, 1);
  assert.equal(input.slot, 1);
});

test("failure capture skips success and saves replay mismatches", t => {
  const file = temporaryTrace(t);
  const args = ["playtest", "--record-failure", file];
  assert.deepEqual(command(args), command(["playtest"]));
  assert(!existsSync(file));
  const unstable = `
    import { game } from "${gameUrl}";
    const initial = game.initial;
    let calls = 0;
    game.initial = () => ({ ...initial(), tick: calls++ });
  `;
  const mismatch = command(args, 1, unstable);
  assert.equal(mismatch.code, "repeatability");
  assert.equal(mismatch.traceRecorded, true);
  assert.equal(command(["inspect", file, "--tick", "0"]).tick, 0);
  command(["playtest", "--record-failure"], 2);
});

test("playtest refuses to overwrite a file and reports write failures", t => {
  const file = temporaryTrace(t);
  writeFileSync(file, "keep");
  for (const target of [file, join(file, "trace.json")]) {
    assert.equal(command(["playtest", "--record", target], 1).code, "write");
  }
  assert.equal(readFileSync(file, "utf8"), "keep");
});

test("trace commands reject absent, nonregular, malformed and unsupported files", t => {
  const file = temporaryTrace(t);
  assert.equal(command(["replay", file], 1).code, "read");
  assert.equal(command(["inspect", ".", "--tick", "0"], 1).code, "read");
  if (process.platform !== "win32") {
    symlinkSync(fixture, file);
    assert.equal(command(["replay", file], 1).code, "read");
    rmSync(file);
  }
  writeFileSync(file, '{"private":"do not disclose",');
  const invalid = command(["replay", file], 1);
  assert.equal(invalid.code, "json");
  assert.doesNotMatch(JSON.stringify(invalid), /do not disclose/);
  const badEncoding = Buffer.from(JSON.stringify(baseline));
  badEncoding[badEncoding.indexOf("seed-dash")] = 0xff;
  writeFileSync(file, badEncoding);
  assert.equal(command(["inspect", file, "--tick", "0"], 1).code, "json");
  writeFileSync(file, JSON.stringify({ ...baseline, version: 2 }));
  const unsupported = command(["inspect", file, "--tick", "0"], 1);
  assert.equal(unsupported.code, "trace");
  assert.equal(unsupported.path, "$.version");
  assert.match(unsupported.reason, /unsupported version 2/);
  writeFileSync(file, JSON.stringify({ ...baseline, steps: [{}] }));
  assert.equal(command(["replay", file], 1).path, "$.steps[0].inputs");
});

test("inspection requires a decimal integer within the trace", () => {
  command(["inspect", fixture], 2);
  for (const value of ["-1", "1.5", "0x1", "1e1", "9007199254740992", "NaN"]) {
    command(["inspect", fixture, "--tick", value], 2);
  }
  assert.match(command(["inspect", fixture, "--tick", "52"], 2).nextStep, /0 to 51/);
});

test("inspection lists the changes of one tick and the timeline of one value", () => {
  const { steps, initialState } = baseline;
  assert.deepEqual(command(["inspect", fixture, "--tick", "0", "--changes"]), {
    ok: true,
    tick: 0,
    inputs: null,
    changes: [],
  });
  const changed = command(["inspect", fixture, "--changes", "--tick", "5"]);
  assert.deepEqual(Object.keys(changed), ["ok", "tick", "inputs", "changes"]);
  assert.deepEqual(changed.inputs, steps[4].inputs);
  assert.deepEqual(
    changed.changes.find((change: { path: string }) => change.path === "$.birds[0].score"),
    { path: "$.birds[0].score", before: 0, after: 1 },
  );

  const scores = [initialState, ...steps.map((step: { expectedState: unknown }) => step.expectedState)].map(
    state => state.birds[0].score,
  );
  const timeline = command(["inspect", fixture, "--path", "$.birds[0].score"]);
  assert.deepEqual([timeline.from, timeline.to, timeline.truncated], [0, 51, undefined]);
  assert.deepEqual(
    timeline.points.map((point: { tick: number; value: number }) => [point.tick, point.value]),
    scores.flatMap((score, tick) => (tick && score === scores[tick - 1] ? [] : [[tick, score]])),
  );
  assert.deepEqual(timeline.points[1].inputs, steps[4].inputs);
  const range = command(["inspect", fixture, "--path", "$.birds[0].score", "--from", "6", "--to", "13"]);
  assert.deepEqual(
    range.points.map((point: { tick: number }) => point.tick),
    [6],
  );
});

test("inspection rejects options that do not fit together", () => {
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
    assert.equal(command(["inspect", fixture, ...args], 2).code, "usage", args.join(" "));
  }
});

test("a partial write never publishes a file or prevents a retry", t => {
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
  assert.equal(command(args).ticks, 51);
});

test("oversize files fail before JSON parsing", t => {
  const file = temporaryTrace(t);
  writeFileSync(file, "");
  truncateSync(file, 16 * 1024 * 1024 + 1);
  const result = command(["replay", file], 1);
  assert.equal(result.code, "read");
  assert.match(result.reason, /16 MiB/);
});

test("file names cannot add lines or terminal controls to diagnostics", () => {
  const result = invoke(["replay", "invalid\nfile\u001b[31m", "--json"]);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trimEnd().split("\n").length, 1);
  assert(!result.stderr.includes("\u001b"));
});

test("publication and inspection share the 16 MiB limit including UTF-8 and newline", t => {
  const file = temporaryTrace(t);
  const trace = { ...baseline, steps: [], rulesRevision: "é" };
  const room = 16 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(trace) + "\n");
  trace.rulesRevision += "a".repeat(room);
  assert.throws(() => publishTrace(file, { ...trace, rulesRevision: trace.rulesRevision + "a" }), /16 MiB/);
  assert(!existsSync(file));
  publishTrace(file, trace);
  assert.equal(statSync(file).size, 16 * 1024 * 1024);
  assert.equal(command(["inspect", file, "--tick", "0"]).tick, 0);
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
