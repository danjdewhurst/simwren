import assert from "node:assert/strict";
import { command, invoke } from "./cli-process.ts";
import {
  readdirSync,
  truncateSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { type Field, game, type Point } from "../examples/seed-dash/game.ts";
import { publishTrace } from "../src/trace-file.ts";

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

function temporaryTrace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "simwren-match-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "my match.json");
}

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

const tideCall = ["playtest", "--game", "tide-call"];

test("Tide Call reports its seed and reproduces the same private trace across processes", t => {
  const file = temporaryTrace(t);
  const copy = temporaryTrace(t);
  const summary = { ok: true, repeatable: true, seed: "port", ticks: 5, scores: [3, 2], winner: 0 };
  for (const path of [file, copy]) {
    assert.deepEqual(command([...tideCall, "--seed", "port", "--record", path]), summary);
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
  }
  const trace = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(trace, JSON.parse(readFileSync(copy, "utf8")));
  assert.equal(trace.gameId, "tide-call");
  assert.equal(trace.initialState.seed, "port");
  assert.deepEqual(command(["replay", file]), {
    ok: true,
    ticks: 5,
    recordedRulesRevision: "1",
    rulesRevision: "1",
  });
  assert.deepEqual(command(["inspect", file, "--tick", "5"]), { ok: true, tick: 5, ...trace.steps[4] });
  assert.deepEqual(command(tideCall), command([...tideCall, "--seed", "harbour"]));
  assert.equal(command([...tideCall, "--seed", "A_0-".repeat(16)]).seed, "A_0-".repeat(16));
  assert.equal(command([...tideCall, "--seed=--json"]).seed, "--json");
});

test("playtest rejects invalid game and seed arguments before publication", t => {
  const file = temporaryTrace(t);
  for (const args of [
    ["playtest", "--game", "unknown"],
    ["playtest", "--game", "seed-dash", "--seed", "port"],
    ["playtest", "--seed", "port"],
    [...tideCall, "--game", "seed-dash"],
    [...tideCall, "--seed"],
    [...tideCall, "--seed", "port", "--seed", "reef"],
    ...["", "a".repeat(65), "private seed", "é"].map(seed => [...tideCall, "--seed", seed]),
  ]) {
    const failure = command([...args, "--record", file], 2);
    assert.doesNotMatch(JSON.stringify(failure), /private seed/);
    assert(!existsSync(file));
  }
});

test("Tide Call replay validates the recorded seed and reconstructs the initial deal", t => {
  const file = temporaryTrace(t);
  command([...tideCall, "--seed", "port", "--record", file]);
  const trace = JSON.parse(readFileSync(file, "utf8"));
  for (const initialState of [null, {}, { seed: 123 }, { seed: "private seed" }]) {
    writeFileSync(file, JSON.stringify({ ...trace, initialState }));
    const failure = command(["replay", file], 1);
    assert.equal(failure.code, "trace");
    assert.equal(failure.path, "$.initialState.seed");
    assert.doesNotMatch(JSON.stringify(failure), /private seed/);
    assert.deepEqual(command(["inspect", file, "--tick", "0"]).expectedState, initialState);
  }

  trace.initialState.seed = "reef";
  writeFileSync(file, JSON.stringify(trace));
  const initial = command(["replay", file], 1);
  assert.equal(initial.code, "initial");
  assert.equal(initial.tick, 0);
  assert.equal(initial.path, "$.dealId");
  assert.equal(initial.expected, trace.initialState.dealId);
  assert.notEqual(initial.actual, initial.expected);
});

test("Tide Call replay detects a rule change at the first affected round", t => {
  const file = temporaryTrace(t);
  command([...tideCall, "--seed", "port", "--record", file]);
  const trace = JSON.parse(readFileSync(file, "utf8"));
  trace.rulesRevision = "old";
  writeFileSync(file, JSON.stringify(trace));
  assert.equal(command(["replay", file]).recordedRulesRevision, "old");

  const edited = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, next) {
        if (!url.endsWith("/tide-call/game.ts")) return next(url, context);
        return { shortCircuit: true, format: "module", source: \`
          import { createTideCall as original } from "\${url}?original";
          export * from "\${url}?original";
          export function createTideCall(seed) {
            const game = original(seed);
            return { ...game, step(state, inputs) {
              const result = game.step(state, inputs);
              if (state.round === 2) result.scores[0]++;
              return result;
            }};
          }
        \` };
      }
    });
  `;
  const failure = command(["replay", file], 1, edited);
  assert.equal(failure.code, "divergence");
  assert.equal(failure.tick, 2);
  assert.equal(failure.path, "$.scores[0]");
  assert.equal(failure.expected, 0);
  assert.equal(failure.actual, 1);
  assert.equal(failure.recordedRulesRevision, "old");
  assert.equal(failure.rulesRevision, "1");
  assert.deepEqual(failure.inputs, trace.steps[1].inputs);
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
  command([...tideCall, "--record", file]);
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
