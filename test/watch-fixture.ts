import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { TestContext } from "node:test";
import { assetFailure } from "../src/cli/project.ts";
import { gameFailure } from "../src/cli/commands.ts";
import { buildProject, startWatchHost, type WatchOptions } from "../src/dev.ts";
import type { DevStatus } from "../src/devtools/model.ts";
import type { Project } from "../src/project.ts";
import { devEvents } from "./dev-events.ts";
import { entry, fixture } from "./project-fixture.ts";

const start = process.cwd();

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
  const build = await buildProject();
  assert(build.ok);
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
    inputs: build.inputs,
    emitted: build.emitted,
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
