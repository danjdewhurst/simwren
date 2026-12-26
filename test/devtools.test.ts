import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, request, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { devEvents } from "./dev-events.ts";
import {
  compilerError,
  configChain,
  devPage,
  earlyScripts,
  errorDetail,
  isBuildInput,
  localPaths,
  type WatchDependencies,
  watchProject,
} from "../src/dev.ts";
import {
  bannerText,
  bannerTexts,
  changeSummary,
  frameMeter,
  frameScale,
  lagText,
  liveNotes,
  maxReportBytes,
  type PageEvent,
  pageError,
  pageErrorLimits,
  pageErrorText,
  pillText,
  reloadNeeded,
  replayNote,
  seatsNote,
  stateLines,
  stepSummary,
  warmupMs,
} from "../src/devtools/model.ts";
import { recordMatch } from "../src/devtools/recording.ts";
import { createDevTools, type LiveMatch } from "../src/devtools/server.ts";
import { acceptsHost, requireLocalHost } from "../src/server.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { changedFields } from "../src/testing/timeline.ts";
import { fieldPath, type TraceValidationError, validateTrace } from "../src/testing/trace.ts";
import { maxTraceBytes } from "../src/trace-file.ts";

test("a compiler error names the first located file, line and column", () => {
  const output = [
    "/project/node_modules/simwren/dist/src/game.d.ts",
    "TSFILE: /project/dist/client.js",
    "client.ts(3,7): error TS2322: Type 'number' is not assignable to type 'string'.",
    "game.ts(9,1): error TS1005: ';' expected.",
  ].join("\n");
  assert.deepEqual(compilerError(output), {
    file: "client.ts",
    line: 3,
    column: 7,
    message: "TS2322: Type 'number' is not assignable to type 'string'.",
  });
  assert.equal(
    compilerError("rules/move.ts(12,4): error TS2304: Cannot find name 'x'.").file,
    "rules/move.ts",
  );
  assert.deepEqual(compilerError("error TS5023: Unknown compiler option 'foo'."), {
    message: "TS5023: Unknown compiler option 'foo'.",
  });
  assert.deepEqual(compilerError(""), {});
  assert.deepEqual(compilerError("game.ts(1,1): warning TS0000: not an error"), {});
});

test("replay, trace validation, changed paths and the debugger share one path format", () => {
  assert.equal(fieldPath("$", "birds", false), "$.birds");
  assert.equal(fieldPath("$.birds", "0", true), "$.birds[0]");
  assert.equal(fieldPath("$", "odd key", false), '$["odd key"]');
  assert.equal(fieldPath("$", "a]b", false), '$["a]b"]');
  const expected = { "odd key": [1] };
  const actual = { "odd key": [2] };
  assert.deepEqual(changedFields(expected, actual), [{ path: '$["odd key"][0]', before: 1, after: 2 }]);
  const lines = stateLines(expected, new Map([['$["odd key"][0]', "changed"]]));
  assert.equal(lines.find(line => line.mark)?.path, '$["odd key"][0]');
  const rules = { slots: 1, tickMs: 100, initial: () => expected, step: () => actual, accepts: () => true };
  const trace = {
    version: 1 as const,
    gameId: "g",
    rulesRevision: "1",
    initialState: expected,
    steps: [{ inputs: [null], expectedState: expected }],
  };
  const replayed = replayTrace(rules as never, trace, "1");
  assert(!replayed.ok && "path" in replayed);
  assert.equal(replayed.path, '$["odd key"][0]');
  assert.throws(
    () => validateTrace({ ...trace, initialState: { "odd key": [Number.NaN] } }),
    (error: TraceValidationError) => error.path === '$.initialState["odd key"][0]',
  );
});

test("a dev host can check the Host header for a room that does not listen", async t => {
  const front = createServer();
  const room = createServer();
  requireLocalHost(front);
  requireLocalHost(room, front);
  front.listen(0, "127.0.0.1");
  await once(front, "listening");
  t.after(() => front.close());
  const address = front.address();
  assert(address && typeof address === "object");
  assert.equal(room.address(), null);
  assert(acceptsHost(room, `127.0.0.1:${address.port}`));
  assert(acceptsHost(room, `localhost:${address.port}`));
  assert(!acceptsHost(room, `127.0.0.1:${address.port + 1}`));
  assert(!acceptsHost(room, `other.invalid:${address.port}`));
});

test("step timing ignores pauses and skipped ticks in the tick interval", () => {
  const step = (tick: number, at: number, gap?: boolean) => ({ tick, ms: 1, publishMs: 0.5, at, gap });
  // Two steps 125 ms apart, a pause of 10 s, then a new match from tick 1.
  const summary = stepSummary(
    [step(1, 0), step(2, 125), step(3, 10125, true), step(4, 10250), step(1, 20000), step(2, 20125)],
    6,
  );
  assert.equal(summary.intervalMs, 125);
  assert.equal(summary.publishMeanMs, 0.5);
  assert.equal(stepSummary([], 0).intervalMs, 0);
});

test("frame statistics share one window, skip the first second and attribute long frames", () => {
  const meter = frameMeter(0);
  meter.frame(400, 500);
  assert.equal(meter.summary().count, 0, "warm-up frames do not count");
  for (let index = 0; index < 300; index++) meter.frame(index === 299 ? 60 : 16, warmupMs + index * 16);
  let summary = meter.summary();
  assert.equal(summary.count, 240);
  assert.equal(summary.slow, 1);
  assert.equal(summary.longestMs, 60);
  assert.equal(summary.longestSource, "");
  meter.longFrame(58, "/client.js draw");
  assert.equal(meter.summary().longestSource, "/client.js draw");
  // A longer frame without attribution replaces the source instead of keeping an older one.
  meter.frame(90, warmupMs + 5000);
  summary = meter.summary();
  assert.equal(summary.longestMs, 90);
  assert.equal(summary.longestSource, "");
  // A background pause is not a frame.
  meter.frame(1500, warmupMs + 7000);
  assert.equal(meter.summary().longestMs, 90);
  // The old slow frames leave the window with their samples.
  for (let index = 0; index < 240; index++) meter.frame(16, warmupMs + 8000 + index * 16);
  summary = meter.summary();
  assert.equal(summary.slow, 0);
  assert.equal(summary.longestMs, 16);
  meter.reset(20000);
  meter.frame(16, 20500);
  assert.equal(meter.summary().count, 0);
});

test("a page reloads only when another room or process replaced the one that served it", () => {
  const status = { boot: "b", generation: 2 };
  assert.equal(reloadNeeded({ boot: "b", generation: 2 }, status), false);
  // The page arrived just before a swap.
  assert.equal(reloadNeeded({ boot: "b", generation: 1 }, status), true);
  // A restarted dev process counts from 1 again.
  assert.equal(reloadNeeded({ boot: "a", generation: 2 }, status), true);
  assert.equal(reloadNeeded({}, status), false);
});

test("the banner, pill and debugger text explain the build state", () => {
  assert.equal(bannerText({ ok: true }), undefined);
  assert.deepEqual(
    bannerText({
      ok: false,
      code: "build",
      reason: "TypeScript compilation failed in game.ts:3:7.",
      nextStep: "Fix it.",
      file: "game.ts",
      line: 3,
      column: 7,
      message: "TS2322: no.",
    }),
    { title: "Build failed", where: "game.ts:3:7", message: "TS2322: no.", next: "Fix it." },
  );
  assert.deepEqual(bannerText({ ok: false, code: "game", reason: "Cannot load.", nextStep: "Check." }), {
    title: "Reload failed",
    where: "Cannot load.",
    message: "",
    next: "Check.",
  });
  const simulation = { sampled: 3, meanMs: 0.04 } as Parameters<typeof pillText>[0] extends infer S
    ? S extends { simulation: infer M }
      ? M
      : never
    : never;
  const frames = { count: 10, meanMs: 16.7 };
  assert.deepEqual(pillText({ building: false, simulation }, true, frames), {
    sim: "Sim 0.04 ms",
    frame: "Frame 16.7 ms",
    lag: "",
    description: "Simulation 0.04 ms per tick. Browser frame 16.7 ms.",
  });
  const slow = pillText({ building: false, simulation, lag: 100 }, true, frames);
  assert.equal(slow.lag, "Lag 100 ms");
  assert.match(slow.description, /\. Lag 100 ms in each direction\.$/);
  assert.equal(lagText({ lag: 0, jitter: 0 }), undefined);
  assert.equal(
    lagText({ lag: 100, jitter: 40 })?.note,
    "--lag delays each message by 100 ms, plus or minus up to 40 ms, in each direction.",
  );
  assert.equal(pillText({ building: true, simulation }, true, frames).sim, "Sim Building…");
  assert.equal(
    pillText(undefined, false, { count: 0, meanMs: 0 }).description,
    "Simulation offline. Browser frame not measured.",
  );
  assert.equal(changeSummary([]), "No fields changed since the previous tick.");
  assert.equal(changeSummary(["$.a", "$.b"]), "Changed: $.a, $.b.");
  assert.equal(changeSummary(["$.a", "$.b", "$.c"], false, 2), "Changed: $.a, $.b and 1 more.");
  assert.equal(changeSummary(["$.a"], true), "Changed: $.a and more.");
  const ran = { boot: "b", generation: 2, buildOk: true };
  assert.equal(replayNote(ran, { boot: "b", generation: 2 }), "");
  assert.match(replayNote(ran, { boot: "b", generation: 3 }), /^Stale: build 3/);
  // A restart of dev counts its builds from 1 again.
  assert.match(replayNote(ran, { boot: "c", generation: 2 }), /^Stale: dev restarted/);
  assert.match(
    replayNote({ ...ran, buildOk: false }, { boot: "b", generation: 2 }),
    /last successful build, 2/,
  );
});

test("debugger lines mark changed and divergent fields with text, not colour alone", () => {
  const lines = stateLines(
    { tick: 2, birds: [{ score: 1 }] },
    new Map([
      ["$.tick", "changed"],
      ["$.birds[0].score", "diverged"],
    ]),
    { path: "$.birds[0].score", value: "2" },
  );
  assert.deepEqual(lines, [
    { text: "{" },
    { text: '  "tick": 2,', path: "$.tick", mark: "changed" },
    { text: '  "birds": [' },
    { text: "    {" },
    { text: '      "score": 1', path: "$.birds[0].score", mark: "diverged", actual: "2" },
    { text: "    }" },
    { text: "  ]" },
    { text: "}" },
  ]);
});

test("debugger lines mark a field that only the current rules have inside its parent", () => {
  /** Render the recorded state with a mark on the first difference that replay reports. */
  function render(expected: unknown, actual: unknown) {
    const game = { slots: 1, tickMs: 100, initial: () => expected, step: () => actual, accepts: () => true };
    const steps = [{ inputs: [null], expectedState: expected }];
    const trace = { version: 1 as const, gameId: "g", rulesRevision: "1", initialState: expected, steps };
    const replayed = replayTrace(game as never, trace, "1");
    assert(!replayed.ok && "path" in replayed);
    assert.equal(replayed.missing, "expected");
    const { path } = replayed;
    const value = JSON.stringify(replayed.actual);
    const lines = stateLines(expected, new Map([[path, "diverged"]]), { path, value });
    const marked = lines.filter(line => line.mark);
    assert.deepEqual(
      marked.map(line => [line.path, line.mark, line.actual]),
      [[path, "diverged", value]],
    );
    return lines.map(line => line.text);
  }
  assert.deepEqual(render({ tick: 1 }, { tick: 1, winner: null }), [
    "{",
    '  "tick": 1',
    '  "winner": absent',
    "}",
  ]);
  // The field goes in the right parent, also when another path starts with the same text.
  assert.deepEqual(render({ a: { x: 1 }, ab: { x: 1 } }, { a: { x: 1 }, ab: { x: 1, 'odd "]key': 2 } }), [
    "{",
    '  "a": {',
    '    "x": 1',
    "  },",
    '  "ab": {',
    '    "x": 1',
    '    "odd \\"]key": absent',
    "  }",
    "}",
  ]);
  assert.deepEqual(render({ a: {}, b: [] }, { a: { "0": 1 }, b: [] }), [
    "{",
    '  "a": {',
    '    "0": absent',
    "  },",
    '  "b": []',
    "}",
  ]);
  assert.deepEqual(render({}, { a: 1 }), ["{", '  "a": absent', "}"]);
  assert.deepEqual(render({ birds: [1] }, { birds: [1, 2, 3] }), [
    "{",
    '  "birds": [',
    "    1",
    "    absent",
    "  ]",
    "}",
  ]);
  assert.deepEqual(render([[]], [[{ x: 1 }]]), ["[", "  [", "    absent", "  ]", "]"]);
});

test("the overlay goes before the last closing body tag in any case", () => {
  const tag = "<script></script>";
  assert.equal(devPage("<p></p></BODY></html>", tag), "<p></p><script></script></BODY></html>");
  assert.equal(
    devPage("<pre></body></pre><body></Body>", tag),
    "<pre></body></pre><body><script></script></Body>",
  );
  assert.equal(devPage("İİ<p></p></body>", tag), "İİ<p></p><script></script></body>");
  assert.equal(devPage("<p>no body</p>", tag), "<p>no body</p><script></script>");
  assert.equal(
    devPage("<!-- <script> --><SCRIPT>1</SCRIPT><script>2</script></body>", tag, "<i>"),
    "<!-- <script> --><i><SCRIPT>1</SCRIPT><script>2</script><script></script></body>",
  );
  assert.equal(devPage("<p></p></body>", tag, "<i>"), "<p></p><i><script></script></body>");
  // A page error in an inline script names its line in index.html.
  const [client = "", script = ""] = ['<script src="/client.js">', "null.boom;"];
  const page = `<body>\n${client}</script>\n<script>\n${script}\n</script>\n</body>`;
  assert.equal(
    devPage(page, tag, earlyScripts).split("\n").indexOf(script),
    page.split("\n").indexOf(script),
  );
});

test("a frame shrinks to fit its column and the window, and the page names missing seats", () => {
  const desktop = { width: 1280, height: 720 };
  assert.equal(frameScale(desktop, { width: 640, height: 720 }), 0.5);
  assert.equal(frameScale(desktop, { width: 1280, height: 180 }), 0.25);
  assert.equal(frameScale({ width: 390, height: 844 }, { width: 2000, height: 2000 }), 1);
  // A very low window can have no space below the controls.
  assert.equal(frameScale(desktop, { width: 640, height: -20 }), 0.1);
  assert.match(seatsNote(undefined), /does not report its seats/);
  assert.equal(seatsNote(8), "");
  assert.equal(seatsNote(9), "This page shows the first 8 of 9 seats.");
});

test("only build inputs start a rebuild", () => {
  const inputs = new Set([resolve("game.ts"), resolve("rules/bonus.ts"), resolve("levels/one.json")]);
  for (const path of [
    "game.ts",
    "rules/bonus.ts",
    "levels/one.json",
    "levels",
    "index.html",
    "assets.json",
  ]) {
    assert(isBuildInput(path, inputs), path);
  }
  // New TypeScript sources count before tsc lists them.
  assert(isBuildInput("rules/new.ts", inputs));
  for (const path of [
    "match.json",
    "README.md",
    "node_modules/x.js",
    ".git/x",
    "game.ts.swp",
    "game.ts~",
    "dist/x.js",
    "4913",
    "screens/first.png",
  ]) {
    assert(!isBuildInput(path, inputs), path);
  }
  // One that the last build did not read does not count again, unless that build failed.
  const unread = new Set([resolve("tests/bot.ts"), resolve("game.ts")]);
  assert(!isBuildInput("tests/bot.ts", inputs, { unread }));
  assert(isBuildInput("tests/bot.ts", inputs, { unread, any: true }));
  assert(isBuildInput("game.ts", inputs, { unread }));
  // Files that tsc wrote in the last build never count, even TypeScript declarations in the project.
  const emitted = new Set([resolve("types/game.d.ts")]);
  assert(!isBuildInput("types/game.d.ts", inputs, { emitted }));
  assert(isBuildInput("types/other.d.ts", inputs, { emitted }));
  // After a failed build, a new file of any type can be the missing module.
  assert(isBuildInput("levels/two.json", new Set(), { any: true }));
  assert(isBuildInput("data.mjs", new Set(), { any: true }));
  assert(!isBuildInput("node_modules/x.js", new Set(), { any: true }));
  assert(!isBuildInput("types/game.d.ts", new Set(), { any: true, emitted }));
});

test("the tsconfig extends chain lists local files, missing ones too, and skips packages", t => {
  const cwd = mkdtempSync(join(tmpdir(), "simwren config "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "config"));
  writeFileSync(
    join(cwd, "tsconfig.json"),
    `// Comments and trailing commas are valid in tsconfig files.
{ "extends": ["./config/base", "@tsconfig/node24/tsconfig.json",], /* "extends": "./no" */ }`,
  );
  writeFileSync(join(cwd, "config/base.json"), '{ "extends": "./strict.json" }');
  assert.deepEqual(configChain(join(cwd, "tsconfig.json")), [
    join(cwd, "tsconfig.json"),
    join(cwd, "config/base.json"),
    join(cwd, "config/strict.json"),
  ]);
  // A directory of the same name does not hide the file. An exact file name needs no .json.
  writeFileSync(join(cwd, "tsconfig.json"), '{ "extends": ["./config", "./plain"] }');
  writeFileSync(join(cwd, "plain"), "{}");
  assert.deepEqual(configChain(join(cwd, "tsconfig.json")), [
    join(cwd, "tsconfig.json"),
    join(cwd, "config.json"),
    join(cwd, "plain"),
  ]);
});

test("messages for the page and stderr use project-relative paths", () => {
  const root = resolve("/work/game");
  const url = pathToFileURL(root).href;
  assert.equal(
    localPaths(`${root}${sep}game.ts and ${url}/simwren.ts?simwren-import=3`, root),
    `.${sep}game.ts and ./simwren.ts`,
  );
  const error = new Error("private detail");
  error.stack = `Error: private detail\n    at other (node:internal/x:1:1)\n    at ${url}/simwren.ts?simwren-import=4:2:7`;
  assert.equal(errorDetail(error, root), "Error: private detail\nat ./simwren.ts:2:7");
  // A shared package can start with the name of the project. Its path stays, and its frame is not a project line.
  const shared = `${pathToFileURL(resolve("/work/game-shared")).href}/rules.ts:3:1`;
  assert.equal(localPaths(`at step (${shared})`, root), `at step (${shared})`);
  assert.equal(localPaths(`${root}.old and ${root}. In "${root}"`, root), `${root}.old and .. In "."`);
  const outside = new Error("shared");
  outside.stack = `Error: shared\n    at step (${shared})\n    at rule (${url}/game.ts:4:2)`;
  assert.equal(errorDetail(outside, root), "Error: shared\nat rule (./game.ts:4:2)");
  // A long message keeps its start and the project line.
  const long = new Error("x".repeat(5_000_000));
  long.stack = `Error: ${long.message}\n    at rule (${url}/game.ts:3:1)`;
  const shown = errorDetail(long, root);
  assert(shown.length < 2100 && shown.startsWith("Error: xxx"));
  assert(shown.endsWith("...\nat rule (./game.ts:3:1)"));
  assert.equal(errorDetail("y".repeat(5_000_000), root).length, 2003);
  // One unreadable property does not hide the others.
  const hostile = (key: string) =>
    Object.defineProperty(new Error("kept"), key, {
      get() {
        throw new Error("getter");
      },
    });
  assert.match(errorDetail(hostile("stack"), root), /^Error: kept$/);
  assert.match(errorDetail(hostile("name"), root), /^Error: kept/);
  assert.match(errorDetail(hostile("message"), root), /^Error: The project threw a value without text\./);
});

class FakeWatcher extends EventEmitter {
  closed = false;
  close() {
    this.closed = true;
  }
}

test("watcher failures reach the report and a recreated directory gets a new watcher", t => {
  // The real directory listing of the checkout has no "levels" or "full". The fake stat knows them.
  const errors: unknown[] = [];
  const warnings: unknown[] = [];
  const changes: string[] = [];
  let recoveries = 0;
  const listeners = new Map<string, (event: string, name: string | null) => void>();
  const watchers = new Map<string, FakeWatcher>();
  const directories = new Map([
    [".", 1],
    ["levels", 2],
    ["full", 3],
  ]);
  let full = false;
  let statError: Error | undefined;
  const dependencies: Partial<WatchDependencies> = {
    recursive: false,
    watch(directory, _options, listener) {
      if (directory === "full" && !full)
        throw Object.assign(new Error("no watches left"), { code: "ENOSPC" });
      const watcher = new FakeWatcher();
      listeners.set(directory, listener);
      watchers.set(directory, watcher);
      return watcher as unknown as FSWatcher;
    },
    stat(path) {
      if (statError) throw statError;
      const ino = directories.get(path);
      return ino === undefined ? undefined : { isDirectory: () => true, ino, dev: 1, birthtimeMs: ino };
    },
  };
  const watch = watchProject(
    {
      changed: path => changes.push(path),
      failed: error => errors.push(error),
      warn: error => warnings.push(error),
      recovered: () => recoveries++,
    },
    dependencies,
  );
  t.after(() => watch.close());
  // The real directory listing has no "levels" or "full". Add them through the root watcher.
  const root = listeners.get(".");
  assert(root);
  root("rename", "levels");
  assert.deepEqual(watch.directories(), [".", "levels"]);
  root("rename", "full");
  assert.equal((errors[0] as { code?: string }).code, "ENOSPC");
  assert.equal(recoveries, 0);
  // The limit rises and the next event for the directory watches it. The failure clears.
  full = true;
  root("change", "full");
  assert.deepEqual(watch.directories(), [".", "full", "levels"]);
  assert.equal(recoveries, 1);

  // An attribute change names the same directory. Its watcher stays.
  const first = watchers.get("levels");
  root("change", "levels");
  assert.equal(watchers.get("levels"), first);
  assert.equal(first?.closed, false);
  // rm -rf levels && mkdir levels before the events arrive: a new inode gets a new watcher.
  directories.set("levels", 4);
  root("rename", "levels");
  assert.equal(first?.closed, true);
  const second = watchers.get("levels");
  assert.notEqual(second, first);
  // With the events between the two steps, the removal closes the watcher and the return adds one.
  directories.delete("levels");
  root("rename", "levels");
  assert.equal(second?.closed, true);
  assert.deepEqual(watch.directories(), [".", "full"]);
  directories.set("levels", 5);
  root("rename", "levels");
  const third = watchers.get("levels");
  assert(third && third !== second);
  listeners.get("levels")?.("change", "one.json");
  assert.deepEqual(changes.slice(-1), [join("levels", "one.json")]);

  // A watcher error on a live directory is a failure. Its next watcher clears it.
  third.emit("error", Object.assign(new Error("too many open files"), { code: "EMFILE" }));
  assert.equal((errors[1] as { code?: string }).code, "EMFILE");
  assert.deepEqual(watch.directories(), [".", "full"]);
  root("change", "levels");
  assert.deepEqual(watch.directories(), [".", "full", "levels"]);
  assert.equal(recoveries, 2);
  // EACCES from one stat is a warning, not a failure, and does not escape the callback.
  statError = Object.assign(new Error("permission denied"), { code: "EACCES" });
  assert.doesNotThrow(() => root("rename", "locked"));
  assert.equal((warnings[0] as { code?: string }).code, "EACCES");
  assert.equal(errors.length, 2);
});

test("the banner shows a stopped watcher, a failed build and a stopped match together", () => {
  const watch = { ok: false, code: "watch", reason: "Cannot watch.", nextStep: "Restart dev." };
  const build = { ok: false, code: "build", reason: "Failed.", nextStep: "Fix it.", file: "game.ts" };
  const room = { ok: false, code: "room", reason: "Tick 9.", nextStep: "Save.", message: "Error: x" };
  assert.deepEqual(bannerTexts({ watch: { ok: true }, build: { ok: true }, room: { ok: true } }), []);
  assert.deepEqual(
    bannerTexts({ watch, build, room }).map(text => text.title),
    ["Watching stopped", "Build failed", "Match stopped"],
  );
  assert.deepEqual(bannerTexts({ watch: { ok: true }, build: { ok: true }, room }), [
    { title: "Match stopped", where: "Tick 9.", message: "Error: x", next: "Save." },
  ]);
  assert.deepEqual(bannerTexts({ watch, build: { ok: true }, room: { ok: true } }), [
    { title: "Watching stopped", where: "Cannot watch.", message: "", next: "Restart dev." },
  ]);
  assert.deepEqual(
    bannerTexts({ watch: { ok: true }, build, room: { ok: true } }).map(text => text.where),
    ["game.ts:1:1"],
  );
});

const origin = "http://127.0.0.1:3177";

test("a page error names the project file, line and column of each browser event", () => {
  const place = (event: PageEvent) => {
    const found = pageError(event, origin);
    assert(found);
    const { url: _url, ...error } = found;
    return error;
  };
  assert.deepEqual(
    place({ message: "Uncaught Error: no", filename: `${origin}/client.js`, lineno: 9, colno: 7 }),
    { message: "Error: no", file: "dist/client.js", line: 9, column: 7 },
  );
  // A module that does not resolve has no line.
  assert.deepEqual(place({ message: "Uncaught TypeError: no", filename: `${origin}/?a=1`, lineno: 0 }), {
    message: "TypeError: no",
    file: "index.html",
  });
  assert.deepEqual(place({ message: "Script error.", filename: "" }), { message: "Script error." });
  assert.equal(place({ message: "x", filename: `${origin}/simwren-ui.js` }).file, "/simwren-ui.js");
  assert.deepEqual(place({ target: { tagName: "SCRIPT", src: `${origin}/client.js` } }), {
    message: "The browser cannot load this script or one of its imports.",
    file: "dist/client.js",
  });
  for (const stack of [
    `Error: no\n    at async load (${origin}/rules/a.js:3:5)\n    at ${origin}/client.js:1:1`,
    `Error: no\n    at ${origin}/rules/a.js:3:5`,
    `load@${origin}/rules/a.js:3:5\n@${origin}/client.js:1:1`,
  ]) {
    const reason = Object.assign(new Error("no"), { stack });
    assert.deepEqual(place({ reason }), {
      message: "Error: no",
      file: "dist/rules/a.js",
      line: 3,
      column: 5,
    });
  }
  assert.deepEqual(place({ reason: "plain" }), { message: "plain" });
  const hostile = {
    get stack() {
      throw new Error("stack");
    },
    toString() {
      throw new Error("text");
    },
  };
  for (const reason of [undefined, hostile])
    assert.deepEqual(place({ reason }), { message: "The page threw a value without text." });
});

test("a page error ignores extensions, the developer tools, images and observer notices", () => {
  const ignored: PageEvent[] = [
    { message: "x", filename: "chrome-extension://abc/content.js", lineno: 1 },
    { message: "x", filename: `${origin}0/client.js`, lineno: 1 },
    { reason: { stack: "Error: x\n    at chrome-extension://abc/content.js:1:2" } },
    { message: "x", filename: `${origin}/simwren-dev/devtools/overlay.js`, lineno: 1 },
    { target: { tagName: "IMG", src: `${origin}/absent.png` } },
    { target: { tagName: "SCRIPT", src: "https://example.invalid/a.js" } },
    { message: "ResizeObserver loop completed with undelivered notifications.", filename: `${origin}/` },
  ];
  for (const event of ignored) assert.equal(pageError(event, origin), undefined, JSON.stringify(event));
});

test("page error text stays on one line, and the banner shows the first error", () => {
  const long = pageError({ message: `a\n\u2028b${"\u0001".repeat(9999)}`, filename: "" }, origin);
  assert.equal(long?.message.length, pageErrorLimits.message);
  assert.match(long.message, /^a b.*…$/);
  assert.equal(pageErrorText([], true), undefined);
  const first = { message: "Error: x", file: "dist/client.js", line: 9, column: 7, source: "boom();" };
  assert.deepEqual(pageErrorText([first], true), {
    title: "Page error",
    where: "dist/client.js:9:7",
    message: "Error: x\nboom();",
    next: "Fix the game code and save it to reload the page.",
  });
  const two = pageErrorText([{ message: "y" }, first], false);
  assert.equal(two?.where, "The browser gives no file.");
  assert.equal(
    two?.next,
    "Fix the game code and restart dev. This page has 1 more error. See the terminal of dev.",
  );
});

const trace = {
  version: 1,
  gameId: "counter",
  rulesRevision: "1",
  initialState: { count: 0 },
  steps: [1, 2, 3].map(count => ({ inputs: [1], expectedState: { count } })),
};

async function serve(
  t: TestContext,
  replay: Parameters<typeof createDevTools>[0]["replay"] = async () => ({ ok: true, ticks: 3 }),
  liveMatch?: () => LiveMatch,
  clientFailed?: Parameters<typeof createDevTools>[0]["clientFailed"],
) {
  const devtools = createDevTools({ replay, modules: "dist/src", liveMatch, clientFailed });
  const server: Server = createServer((req, res) => {
    if (!devtools.handle(req, res)) res.writeHead(418).end();
  });
  server.on("upgrade", (req, socket, head) => {
    if (!devtools.upgrade(req, socket, head)) socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    devtools.close();
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert(address && typeof address === "object");
  return { devtools, port: address.port, base: `http://127.0.0.1:${address.port}/simwren-dev/` };
}

const json = { "Content-Type": "application/json; charset=utf-8" };

async function open(base: string, body: unknown = trace) {
  const response = await fetch(`${base}trace`, { method: "POST", headers: json, body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  return (await response.json()).trace as string;
}

test("developer routes inspect an opened trace and leave other paths to the game", async t => {
  const { base, devtools } = await serve(t);
  const root = base.replace("/simwren-dev/", "");
  assert.equal((await fetch(`${root}/`)).status, 418);
  assert.equal((await fetch(`${root}/simwren-dev`)).status, 418);
  const opened = await fetch(`${base}trace`, { method: "POST", headers: json, body: JSON.stringify(trace) });
  const summary = await opened.json();
  assert.match(summary.trace, /^[0-9a-f]{32}$/);
  assert.deepEqual(summary, {
    ok: true,
    trace: summary.trace,
    gameId: "counter",
    rulesRevision: "1",
    ticks: 3,
  });
  for (const tick of [0, 2, 3]) {
    const response: Response = await fetch(`${base}tick?trace=${summary.trace}&n=${tick}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.deepEqual(body, {
      ok: true,
      tick,
      inputs: tick ? [1] : null,
      expectedState: { count: tick },
      changes: tick ? ["$.count"] : [],
    });
  }
  const replayed = await fetch(`${base}replay`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ trace: summary.trace }),
  });
  assert.deepEqual(await replayed.json(), {
    ok: true,
    ticks: 3,
    ran: { boot: devtools.status().boot, generation: 1, buildOk: true },
  });
  const restored = await open(base, { ...trace, restored: true });
  assert.notEqual(restored, summary.trace);
  // Both traces stay open, so two debugger tabs do not replace each other's trace.
  assert.equal((await fetch(`${base}tick?trace=${summary.trace}&n=1`)).status, 200);
  assert.equal((await fetch(`${base}tick?trace=${restored}&n=1`)).status, 200);
});

test("the tick route flags a truncated list of changed paths", async t => {
  const { base } = await serve(t);
  const before = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`k${i}`, i]));
  const after = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`k${i}`, i + 1]));
  const id = await open(base, {
    ...trace,
    initialState: before,
    steps: [{ inputs: [], expectedState: after }],
  });
  const body = await (await fetch(`${base}tick?trace=${id}&n=1`)).json();
  assert.equal(body.changes.length, 200);
  assert.equal(body.changesTruncated, true);
});

test("a stale or missing trace id is refused and the oldest of five traces closes", async t => {
  const { base } = await serve(t);
  assert.equal((await fetch(`${base}tick?n=0`)).status, 400);
  const stale = await fetch(`${base}tick?trace=0123&n=0`);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, "trace");
  const replay = await fetch(`${base}replay`, { method: "POST", headers: json, body: '{"trace":"0123"}' });
  assert.equal(replay.status, 409);
  const ids = [];
  for (const revision of ["1", "2", "3", "4", "5"])
    ids.push(await open(base, { ...trace, rulesRevision: revision }));
  assert.equal((await fetch(`${base}tick?trace=${ids[0]}&n=0`)).status, 409);
  for (const id of ids.slice(1)) assert.equal((await fetch(`${base}tick?trace=${id}&n=0`)).status, 200);
});

test("the live route opens a copy of the current match, or says why it has none", async t => {
  const project = { gameId: "counter", rulesRevision: "1" };
  let live: LiveMatch = { ...project, supported: false, match: undefined };
  const { base, devtools } = await serve(
    t,
    async trace => ({ ok: true, ticks: trace.steps.length, restored: true, note: "Saved progress." }),
    () => live,
  );
  const post = (path: string, body = "{}", headers: Record<string, string> = json) =>
    fetch(base + path, { method: "POST", headers, body });
  const openLive = async () => {
    const response = await post("live");
    assert.equal(response.status, 200);
    return response.json();
  };
  // A missing recording is an answer, not an HTTP error.
  assert.deepEqual(await openLive(), {
    ok: false,
    code: "recording",
    reason: "The host of this project does not record matches.",
    nextStep: "Use createHost from the current SDK in simwren.ts, or open a trace file.",
  });
  live = { ...project, supported: true, match: undefined };
  assert.equal((await openLive()).reason, "No match has started.");
  live = { ...project, supported: true, match: recordMatch(Number.NaN, 20).open() };
  assert.match((await openLive()).reason, /^The initial state cannot be recorded at \$: /);

  const recorder = recordMatch({ count: 0 }, 20, { ticks: 2 });
  recorder.record([1], { count: 1 });
  recorder.record([null], { count: 1 });
  recorder.record([1], { count: 2 });
  live = { ...project, supported: true, match: recorder.open() };
  devtools.roomFailed({ ok: false, code: "room", reason: "Room failed.", message: "Error: x" });
  const summary = await openLive();
  assert.deepEqual(summary, {
    ok: true,
    trace: summary.trace,
    ...project,
    ticks: 2,
    startTick: 1,
    failed: { reason: "Room failed.", message: "Error: x" },
  });
  const tick = async (n: number) => (await fetch(`${base}tick?trace=${summary.trace}&n=${n}`)).json();
  assert.deepEqual(await tick(0), {
    ok: true,
    tick: 0,
    inputs: null,
    expectedState: { count: 1 },
    changes: [],
  });
  assert.deepEqual((await tick(1)).changes, []);
  assert.deepEqual(await tick(2), {
    ok: true,
    tick: 2,
    inputs: [1],
    expectedState: { count: 2 },
    changes: ["$.count"],
  });
  assert.equal((await tick(3)).code, "usage");
  // The note about saved progress of the CLI does not apply.
  const replayed = await (await post("replay", JSON.stringify({ trace: summary.trace }))).json();
  assert.deepEqual(replayed, {
    ok: true,
    ticks: 2,
    restored: true,
    ran: { boot: devtools.status().boot, generation: 1, buildOk: true },
  });
  // Later ticks do not change the open copy, and the same ticks keep one id.
  assert.equal((await openLive()).trace, summary.trace);
  recorder.record([1], { count: 3 });
  live = { ...project, supported: true, match: recorder.open() };
  assert.notEqual((await openLive()).trace, summary.trace);
  assert.deepEqual((await tick(2)).expectedState, { count: 2 });

  // The route has the same guards as the other developer routes.
  for (const headers of [
    { ...json, Origin: "https://example.invalid" },
    { ...json, "Sec-Fetch-Site": "cross-site" },
    { "Content-Type": "text/plain" },
  ])
    assert.equal((await post("live", "{}", headers)).status, 403);
  assert.equal((await fetch(`${base}live`)).status, 404);
});

test("the debugger explains a stopped, a cut and an incomplete live match", () => {
  assert.deepEqual(liveNotes({ ticks: 5, startTick: 0 }), []);
  const failed = { reason: "Room failed during tick at tick 105.", message: "Error: x" };
  assert.deepEqual(liveNotes({ ticks: 5, startTick: 100, failed }), [
    "The match stopped after match tick 105. Room failed during tick at tick 105. Error: x",
    "This match is too long to hold from the start. Tick 0 here is match tick 100. Earlier ticks are gone.",
  ]);
  // The recording ended before the match, so its last tick is not the last tick of the match.
  assert.deepEqual(liveNotes({ ticks: 5, startTick: 0, failed, stopped: "Too slow." }), [
    "The match stopped. Room failed during tick at tick 105. Error: x",
    "Too slow. Later ticks have no recording.",
  ]);
});

/** Stream a body of `size` bytes and resolve with the response, without waiting for the upload to end. */
function stream(port: number, size: number) {
  return new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path: "/simwren-dev/trace",
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": size },
    });
    req.on("response", response => {
      let body = "";
      response.on("data", chunk => {
        body += chunk;
      });
      response.on("end", () => resolve({ status: response.statusCode, body }));
      response.on("error", () => resolve({ status: response.statusCode, body }));
    });
    // The host closes the connection after its answer. A write after that fails with a reset.
    req.on("error", error => {
      if (!["EPIPE", "ECONNRESET"].includes((error as { code?: string }).code ?? "")) reject(error);
    });
    const chunk = Buffer.alloc(1024 * 1024, " ");
    let sent = 0;
    const write = () => {
      while (sent < size) {
        const next = chunk.subarray(0, Math.min(chunk.length, size - sent));
        sent += next.length;
        if (!req.write(next)) return void req.once("drain", write);
      }
      req.end();
    };
    write();
  });
}

test("developer routes refuse oversized traces and report a failed replay", async t => {
  const { base, port } = await serve(t, async () => {
    throw new Error("private detail");
  });
  const id = await open(base);
  const large = await stream(port, maxTraceBytes + 1);
  assert.equal(large.status, 413);
  assert.equal(JSON.parse(large.body).code, "read");
  const invalid = await fetch(`${base}trace`, { method: "POST", headers: json, body: "\xff" });
  assert.equal((await invalid.json()).code, "json");
  const wrong = await fetch(`${base}trace`, { method: "POST", headers: json, body: '{"version":2}' });
  assert.equal(wrong.status, 400);
  // Failed uploads keep the earlier trace open.
  assert.equal((await fetch(`${base}tick?trace=${id}&n=1`)).status, 200);
  const failed = await fetch(`${base}replay`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ trace: id }),
  });
  assert.equal(failed.status, 500);
  const body = await failed.text();
  assert.equal(JSON.parse(body).code, "game");
  assert.doesNotMatch(body, /private detail/);
});

test("developer routes refuse other sites and answer no CORS preflight", async t => {
  const { base } = await serve(t);
  const id = await open(base);
  const host = new URL(base).host;
  const refusedHeaders: Record<string, string>[] = [
    { Origin: "null" },
    { Origin: "https://example.invalid" },
    { "Sec-Fetch-Site": "cross-site" },
    { "Sec-Fetch-Site": "same-site" },
  ];
  for (const headers of refusedHeaders) {
    for (const path of ["status", `tick?trace=${id}&n=1`, "debugger", "seats", "devtools/overlay.js"]) {
      const response = await fetch(base + path, { headers });
      assert.equal(response.status, 403, `${JSON.stringify(headers)} ${path}`);
      assert.equal(response.headers.get("access-control-allow-origin"), null);
      await response.body?.cancel();
    }
    const replay = await fetch(`${base}replay`, {
      method: "POST",
      headers: { ...json, ...headers },
      body: JSON.stringify({ trace: id }),
    });
    assert.equal(replay.status, 403);
  }
  // A link from another site may open a developer page. Its data routes stay closed to that site.
  // fetch sets its own Sec-Fetch-Mode, so these requests use node:http.
  const navigate = {
    "Sec-Fetch-Site": "cross-site",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Dest": "document",
  };
  const send = async (path: string, headers: Record<string, string>, method = "GET") => {
    const req = request(base + path, { method, headers });
    req.end();
    const [response] = await once(req, "response");
    response.resume();
    return response as IncomingMessage;
  };
  for (const path of ["debugger", "seats"]) {
    const page = await send(path, navigate);
    assert.equal(page.statusCode, 200);
    const policy = String(page.headers["content-security-policy"]);
    assert.match(policy, /default-src 'none'.*frame-ancestors 'none'/);
    assert.equal(policy.includes("frame-src 'self'"), path === "seats");
  }
  for (const path of ["status", `tick?trace=${id}&n=1`, "devtools/debugger.js", "debugger/x", "events"]) {
    assert.equal((await send(path, navigate)).statusCode, 403, path);
  }
  for (const headers of [
    { ...navigate, "Sec-Fetch-Dest": "iframe" },
    { ...navigate, "Sec-Fetch-Mode": "no-cors" },
  ]) {
    for (const path of ["debugger", "seats"])
      assert.equal((await send(path, headers)).statusCode, 403, JSON.stringify(headers));
  }
  for (const path of ["debugger", "seats"])
    assert.equal((await send(path, navigate, "POST")).statusCode, 403);
  assert.equal((await send("replay", { ...json, ...navigate }, "POST")).statusCode, 403);
  const acceptedHeaders: Record<string, string>[] = [
    {},
    { "Sec-Fetch-Site": "same-origin" },
    { "Sec-Fetch-Site": "none" },
    { Origin: `http://${host}` },
  ];
  for (const headers of acceptedHeaders) {
    const response = await fetch(`${base}status`, { headers });
    assert.equal(response.status, 200, JSON.stringify(headers));
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
  const preflight = await fetch(`${base}replay`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://example.invalid",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  assert(preflight.status >= 400);
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);
  assert.equal(preflight.headers.get("access-control-allow-methods"), null);
});

test("the page error route reports each error once, checks it and bounds it", async t => {
  const printed: string[] = [];
  const { devtools, base } = await serve(t, undefined, undefined, error =>
    printed.push(JSON.stringify(error)),
  );
  const { boot } = devtools.status();
  const post = (body: unknown, headers: Record<string, string> = json) =>
    fetch(`${base}client-error`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const send = async (fields: object) => (await post({ boot, generation: 1, ...fields })).json();
  const error = { message: "Error: x", file: "dist/client.js", line: 9, column: 7, source: "boom();" };

  // Another site, another content type and a broken body record nothing.
  for (const headers of [
    { ...json, Origin: "https://example.invalid" },
    { ...json, Origin: "null" },
    { ...json, "Sec-Fetch-Site": "cross-site" },
    { "Content-Type": "text/plain" },
  ])
    assert.equal((await post({ boot, generation: 1, ...error }, headers)).status, 403);
  assert.equal((await fetch(`${base}client-error`)).status, 404);
  assert.equal((await post("{")).status, 400);
  for (const body of [null, [], "1", { boot, generation: 1 }, { boot, generation: 1, message: " \n" }])
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  const large = await post({ boot, generation: 1, message: "x".repeat(maxReportBytes) });
  assert.equal(large.status, 413);
  assert.match((await large.json()).reason, /4 KiB/);
  // A page of an earlier build or process.
  assert.deepEqual(await send({ ...error, generation: 0 }), { ok: true, recorded: false });
  assert.deepEqual(await send({ ...error, boot: "old" }), { ok: true, recorded: false });
  assert.deepEqual(printed, []);
  assert.equal("client" in devtools.status(), false);

  assert.deepEqual(await send(error), { ok: true, recorded: true });
  assert.deepEqual(await send(error), { ok: true, recorded: false });
  const failure = {
    ok: false,
    code: "client",
    reason: "The page has an error.",
    nextStep: "Fix the game code and save it to reload the page.",
    ...error,
  };
  assert.deepEqual((await (await fetch(`${base}status`)).json()).client, failure);
  // The host cuts the text and drops wrong positions. The first error stays in the status.
  await send({ message: `a\nb${"c".repeat(1000)}`, file: 5, line: 3 });
  await send({ message: "d", file: "dist/a.js", line: -1, column: 2, source: {} });
  assert.deepEqual(printed.slice(1), [
    JSON.stringify({ message: `a b${"c".repeat(pageErrorLimits.message - 4)}…` }),
    JSON.stringify({ message: "d", file: "dist/a.js" }),
  ]);
  assert.deepEqual(devtools.status().client, failure);

  // The longest report of the overlay fits, also when each character needs an escape.
  const longest = JSON.stringify({
    boot,
    generation: Number.MAX_SAFE_INTEGER,
    message: "\u0001".repeat(pageErrorLimits.message),
    file: "\u0001".repeat(pageErrorLimits.file),
    line: Number.MAX_SAFE_INTEGER,
    column: Number.MAX_SAFE_INTEGER,
    source: "\u0001".repeat(pageErrorLimits.source),
  });
  assert(Buffer.byteLength(longest) <= maxReportBytes, String(longest.length));

  // A page that never stops sending cannot fill the log.
  for (let index = 0; index < 30; index++) await send({ message: `Error ${index}` });
  assert.equal(printed.length, 20);
  devtools.reloaded(2);
  assert.equal("client" in devtools.status(), false);
  assert.equal((await send(error)).recorded, false);
  assert.equal((await send({ ...error, generation: 2 })).recorded, true);
  assert.equal(printed.length, 21);
});

/** Send one raw request line, so the client cannot normalise the path. */
async function raw(port: number, path: string) {
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  socket.end(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
  let text = "";
  for await (const chunk of socket) text += chunk;
  return text.split("\r\n")[0];
}

test("a path that is not a relative URL cannot stop the dev host", async t => {
  const { port, base } = await serve(t);
  assert.equal(await raw(port, "//"), "HTTP/1.1 418 I'm a Teapot");
  assert.equal(await raw(port, "//["), "HTTP/1.1 418 I'm a Teapot");
  assert.equal(await raw(port, "/simwren-dev//["), "HTTP/1.1 404 Not Found");
  assert.equal((await fetch(`${base}status`)).status, 200);
});

test("step timing separates the slowest ticks and sends build status over a WebSocket", async t => {
  const { devtools, base, port } = await serve(t);
  const plain = await fetch(`${base}events`);
  assert.equal(plain.status, 426);
  const { socket, until } = devEvents(`ws://127.0.0.1:${port}/simwren-dev/events`);
  type Status = ReturnType<typeof devtools.status>;
  const first = await until<Status>("status");
  assert.deepEqual(first.build, { ok: true });
  assert.equal(first.simulation.steps, 0);
  assert.equal(first.attempt, 1);
  assert.equal(first.building, false);
  assert.match(first.boot, /^[0-9a-f-]{36}$/);
  for (const [tick, ms] of [
    [1, 0.5],
    [2, 4],
    [3, 0.25],
    [4, 4],
    [5, 9],
    [6, 1],
    [7, 2],
  ] as const)
    devtools.recordStep(ms, 0.1, tick);
  const timed = await until<Status["simulation"]>("simulation");
  assert.equal(timed.steps, 7);
  assert.equal(timed.sampled, 7);
  assert.equal(timed.lastMs, 2);
  assert.equal(timed.maxMs, 9);
  assert.equal(timed.meanMs, 2.964);
  assert.deepEqual(timed.slowest, [
    { tick: 5, ms: 9 },
    { tick: 2, ms: 4 },
    { tick: 4, ms: 4 },
    { tick: 7, ms: 2 },
    { tick: 6, ms: 1 },
  ]);
  for (let tick = 8; tick <= 300; tick++) devtools.recordStep(0.1, 0, tick);
  assert.equal(devtools.status().simulation.sampled, 240);
  assert.equal(devtools.status().simulation.steps, 300);

  devtools.building(2, ["game.ts"]);
  const building = await until<Status>("status", data => data.building);
  assert.equal(building.attempt, 2);
  assert.deepEqual(building.changed, ["game.ts"]);
  devtools.failed({ ok: false, code: "build", reason: "Failed.", nextStep: "Fix it.", file: "game.ts" });
  const failed = await until<Status>("status", data => !data.building && !data.build.ok);
  assert.equal(failed.build.file, "game.ts");
  assert.equal(failed.attempt, 2);
  // The same failure again is a new attempt, so an agent can tell it apart.
  devtools.building(3, ["game.ts"]);
  devtools.failed({ ok: false, code: "build", reason: "Failed.", nextStep: "Fix it.", file: "game.ts" });
  assert.equal((await until<Status>("status", data => data.attempt === 3 && !data.building)).build.ok, false);
  devtools.reloaded(2);
  const reloaded = await until<Status>("status", data => data.generation === 2);
  assert.deepEqual(reloaded.build, { ok: true });
  assert.equal(reloaded.simulation.steps, 0);
  devtools.watchFailed({ ok: false, code: "watch", reason: "Cannot watch.", nextStep: "Restart." });
  assert.equal((await until<Status>("status", data => !data.watch.ok)).watch.code, "watch");
  const closed = once(socket, "close");
  devtools.close();
  assert.equal((await closed)[0], 1001);
});

test("an event socket that sends too much closes alone and the host keeps serving", async t => {
  const { base, port } = await serve(t);
  const url = `ws://127.0.0.1:${port}/simwren-dev/events`;
  const { socket, until } = devEvents(url);
  await until("status");
  const closed = once(socket, "close");
  // ws refuses a message over maxPayload with an error event on the server socket.
  socket.send("x".repeat(2000));
  assert.equal((await closed)[0], 1009);
  assert.equal((await fetch(`${base}status`)).status, 200);
  const next = devEvents(url);
  t.after(() => next.socket.terminate());
  assert.equal((await next.until<{ ok: boolean }>("status")).ok, true);
});

test("the host refuses a 33rd event socket and drops one that stops reading", { timeout: 30000 }, async t => {
  const { devtools, port } = await serve(t);
  const url = `ws://127.0.0.1:${port}/simwren-dev/events`;
  const open = Array.from({ length: 32 }, () => devEvents(url));
  t.after(() => {
    for (const { socket } of open) socket.terminate();
  });
  await Promise.all(open.map(({ until }) => until("status")));
  const extra = new WebSocket(url);
  const [req, response] = await once(extra, "unexpected-response");
  assert.equal(response.statusCode, 503);
  req.destroy();

  // A reader that stops reading: a raw upgrade that never reads past the handshake.
  for (const { socket } of open.slice(1)) {
    const closed = once(socket, "close");
    socket.terminate();
    await closed;
  }
  const { until } = open[0] as (typeof open)[number];
  const slow = connect(port, "127.0.0.1");
  await once(slow, "connect");
  slow.write(
    `GET /simwren-dev/events HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  );
  const [handshake] = await once(slow, "data");
  assert.match(String(handshake), /^HTTP\/1\.1 101/);
  slow.pause();
  // Each status lists about 100 KiB of changed files, 40 MiB in all. The kernel buffers fill first.
  const files = Array.from({ length: 1000 }, (_, index) => `levels/${"x".repeat(90)}${index}.ts`);
  for (let attempt = 2; attempt <= 400; attempt++) {
    devtools.building(attempt, files);
    await new Promise(resolve => setImmediate(resolve));
  }
  // The reading socket got every status. The host closed the slow one, so it ends after its buffer.
  assert.equal((await until<{ attempt: number }>("status", data => data.attempt === 400)).attempt, 400);
  const closed = once(slow, "close");
  slow.resume();
  slow.on("data", () => {});
  await closed;
});

test("event sockets from another site or with a wrong path are refused", async t => {
  const { port } = await serve(t);
  for (const [path, headers, code] of [
    ["/simwren-dev/events", { Origin: "https://example.invalid" }, 403],
    ["/simwren-dev/events", { Origin: "null" }, 403],
    ["/simwren-dev/other", {}, 404],
  ] as const) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    const [req, response] = await once(socket, "unexpected-response");
    assert.equal(response.statusCode, code, path);
    req.destroy();
  }
  const { until } = devEvents(`ws://127.0.0.1:${port}/simwren-dev/events`, {
    Origin: `http://127.0.0.1:${port}`,
  });
  assert.equal((await until<{ ok: boolean }>("status")).ok, true);
});
