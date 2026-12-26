import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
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

/** Report the usual files without a check, for tests of what follows a build. Node runs the sources. */
export function skipCompile(project: Fixture) {
  const files = sources.flatMap(name => [
    project.file(name),
    `TSFILE: ${project.file(`dist/${name.replace(".ts", ".js")}`)}`,
  ]);
  useCompiler(project, `console.log(${JSON.stringify(files.join("\n"))});`);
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
