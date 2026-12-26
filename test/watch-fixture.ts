import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import type { TestContext } from "node:test";
import { assetFailure } from "../src/cli/project.ts";
import { gameFailure } from "../src/cli/commands.ts";
import { startWatchHost, type WatchOptions } from "../src/dev.ts";
import type { DevStatus } from "../src/devtools/model.ts";
import type { Project } from "../src/project.ts";
import { devEvents } from "./dev-events.ts";
import { entry, linkedFixture as fixture } from "./project-fixture.ts";

const start = process.cwd();
const sources = ["client.ts", "game.ts", "simwren.ts"];

type Fixture = Pick<ReturnType<typeof fixture>, "file" | "write">;

/** Replace the compiler of a fixture. The checkout compiler stays. */
export function useCompiler({ file, write }: Fixture, source: string) {
  rmSync(file("node_modules/typescript"), { recursive: true });
  mkdirSync(file("node_modules/typescript/bin"), { recursive: true });
  write("node_modules/typescript/bin/tsc", source);
}

const usualFiles = `import { resolve } from "node:path";
for (const name of ["client", "game", "simwren"])
  console.log(resolve(name + ".ts") + "\\nTSFILE: " + resolve("dist", name + ".js"));`;
/** Report the usual files without a check, for tests of what follows a build. Node runs the sources. */
export function skipCompile(project: Fixture) {
  useCompiler(project, usualFiles);
}

/** Give a host in this process the result of `skipCompile` without a new process for each build. */
function answerSkipped(t: TestContext) {
  const { spawn } = childProcess;
  const answer = (command: string, args: string[], options: childProcess.SpawnOptions) => {
    if (args[0] !== "node_modules/typescript/bin/tsc" || readFileSync(args[0], "utf8") !== usualFiles)
      return spawn(command, args, options);
    const files = sources.flatMap(name => [
      resolve(name),
      `TSFILE: ${resolve("dist", name.replace(".ts", ".js"))}`,
    ]);
    const child = Object.assign(new EventEmitter(), { stdout: Readable.from([files.join("\n")]) });
    child.stdout.once("end", () => child.emit("close", 0));
    return child;
  };
  const spawning = t.mock.method(childProcess, "spawn", answer as typeof spawn);
  syncBuiltinESMExports();
  t.after(() => {
    spawning.mock.restore();
    syncBuiltinESMExports();
  });
}

/**
 * Stand in for the type check with one rule: a number constant must not hold text. The result reads the
 * sources like TypeScript, for tests of what the host does with a failed build.
 */
export function checkNumbers(project: Fixture) {
  useCompiler(
    project,
    `
    import { globSync, readFileSync } from "node:fs";
    import { resolve } from "node:path";
    for (const file of globSync("*.ts")) {
      console.log(resolve(file));
      const wrong = /: number = ["']/.test(readFileSync(file, "utf8"));
      if (wrong) process.exitCode = 1;
      console.log(wrong ? file + "(1,7): error TS2322: Wrong type." : "TSFILE: " + resolve("dist", file.replace(".ts", ".js")));
    }
  `,
  );
}

/**
 * Hold back each timer of the host with one of these delays. `run` fires the waiting ones at once, so a test
 * neither waits for them nor races them.
 */
export function holdTimers(t: TestContext, ...delays: number[]) {
  const waiting = new Map<unknown, () => void>();
  const { setTimeout, clearTimeout } = globalThis;
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms?: number, ...args: []) => {
    const held = ms !== undefined && delays.includes(ms);
    const timer = setTimeout(held ? () => {} : run, held ? 0 : ms, ...args);
    if (held) waiting.set(timer, run);
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", (timer?: NodeJS.Timeout) => {
    waiting.delete(timer);
    clearTimeout(timer);
  });
  return {
    waiting: () => waiting.size,
    run() {
      const due = [...waiting.values()];
      waiting.clear();
      for (const run of due) run();
    },
  };
}

// The first build is not under test, so the host starts with its file list and an empty client.
// The host changes the process directory. Keep tests in each file sequential.
export async function host(
  t: TestContext,
  options: Partial<WatchOptions> = {},
  prepare?: (project: ReturnType<typeof fixture>) => void,
) {
  const project = fixture(t);
  prepare?.(project);
  answerSkipped(t);
  process.chdir(project.cwd);
  t.after(() => process.chdir(start));
  mkdirSync("dist");
  project.write("dist/client.js", "");
  const loaded: string[] = [];
  const reports: Parameters<WatchOptions["report"]>[0][] = [];
  async function load(key: number) {
    const url = `${pathToFileURL(resolve("simwren.ts")).href}?watch-test=${key}`;
    const { default: loadedProject }: { default: Project } = await import(url);
    loaded.push(loadedProject.rulesRevision);
    return loadedProject;
  }
  const initial = await load(1);
  const watch = await startWatchHost(initial, 0, {
    load,
    replay: async () => ({ ok: true }),
    describe: error => assetFailure(error) ?? gameFailure(error, true),
    report: event => reports.push(event),
    inputs: [...sources, "tsconfig.json"].map(file => resolve(file)),
    ...options,
  });
  t.after(() => watch.close());
  const events = devEvents(`ws://127.0.0.1:${watch.port}/simwren-dev/events`);
  t.after(() => events.socket.terminate());
  const until = (match: (status: DevStatus) => boolean) => events.until<DevStatus>("status", match);
  await until(() => true);
  /** Wait until no build runs, after any change that the watcher may still report. */
  async function settle() {
    await new Promise(resolve => setTimeout(resolve, 300));
    if (watch.status().building) await until(status => !status.building);
    return watch.status();
  }
  return { ...project, watch, loaded, reports, until, load, settle };
}

export const revision = (value: string) => entry.replace('rulesRevision: "1"', `rulesRevision: "${value}"`);
