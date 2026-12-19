import assert from "node:assert/strict";
import test from "node:test";
import type { Project } from "../src/project.ts";
import { host, revision } from "./watch-fixture.ts";

test("an import that never settles times out and a reload that keeps the project fails", {
  timeout: 60000,
}, async t => {
  let mode: "hang" | "same" | "load" = "hang";
  let current: Project | undefined;
  const { write, until, reports, load } = await host(t, {
    loadTimeoutMs: 300,
    async load(key) {
      if (mode === "hang") return new Promise<Project>(() => {});
      if (mode === "same" && current) return current;
      current = await load(key);
      return current;
    },
  });
  write("simwren.ts", revision("2"));
  const hung = await until(status => !status.building && !status.build.ok);
  assert.equal(hung.generation, 1);
  assert.equal(hung.build.ok, false);
  assert.match(hung.build.reason ?? "", /did not finish loading within 0\.3 s/);
  assert.match(hung.build.nextStep ?? "", /top-level await/);
  mode = "load";
  write("simwren.ts", revision("3"));
  await until(status => status.generation === 2);
  mode = "same";
  write("simwren.ts", revision("4"));
  const same = await until(status => !status.building && !status.build.ok);
  assert.equal(same.generation, 2);
  assert.match(same.build.reason ?? "", /same project/);
  assert(reports.some(event => !event.ok && /same project/.test(event.reason)));
});

test("a newly discovered dependency can invalidate the import before its file event", {
  timeout: 30000,
}, async t => {
  let first = true;
  const { load, write, until, reports } = await host(t, {
    async load(key) {
      const candidate = await load(key);
      if (first) {
        first = false;
        // The watcher cannot deliver this event before the import promise resolves.
        write("extra.ts", "export const value: number = 'broken';");
      }
      return candidate;
    },
  });
  write("extra.ts", "export const value = 1;");
  await until(status => !status.building && !status.build.ok);
  assert(!reports.some(event => event.ok));
});
