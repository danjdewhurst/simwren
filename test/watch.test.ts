// The watch host in this process. Each test changes the working directory, so this file runs alone.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { assetFailure } from "../src/cli/project.ts";
import { gameFailure } from "../src/cli/commands.ts";
import { buildProject, startWatchHost, type WatchOptions } from "../src/dev.ts";
import type { DevStatus } from "../src/devtools/model.ts";
import type { Project } from "../src/project.ts";
import { devEvents } from "./dev-events.ts";
import { entry, fixture, html } from "./project-fixture.ts";

const start = process.cwd();

async function host(t: TestContext, options: Partial<WatchOptions> = {}) {
  const project = fixture(t);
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
    ...options,
  });
  t.after(() => watch.close());
  const events = devEvents(`ws://127.0.0.1:${watch.port}/simwren-dev/events`);
  t.after(() => events.socket.terminate());
  const until = (match: (status: DevStatus) => boolean) => events.until<DevStatus>("status", match);
  await until(() => true);
  return { ...project, watch, loaded, reports, until, load };
}

const revision = (value: string) => entry.replace('rulesRevision: "1"', `rulesRevision: "${value}"`);

test("a save after the compile and before the import never runs unchecked sources", {
  timeout: 60000,
}, async t => {
  let saved = false;
  const { write, until, loaded, watch } = await host(t, {
    compiled() {
      // The editor saves a type error after tsc read the earlier source.
      if (saved) return;
      saved = true;
      write("simwren.ts", `const unchecked: number = "x";\n${revision("unchecked")}`);
    },
  });
  write("simwren.ts", revision("2"));
  const failed = await until(status => !status.building && !status.build.ok);
  assert.equal(failed.generation, 1);
  assert.equal(failed.build.ok, false);
  assert.equal(failed.build.file, "simwren.ts");
  assert(failed.attempt >= 3, `attempt ${failed.attempt}`);
  assert(!loaded.includes("unchecked"), loaded.join());
  write("simwren.ts", revision("3"));
  const fixed = await until(status => status.generation === 2);
  assert.equal(fixed.build.ok, true);
  assert.deepEqual(loaded, ["1", "3"]);
  assert.equal(watch.status().generation, 2);
});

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

test("a failed import names the error on stderr only, and an asset failure keeps the room", {
  timeout: 60000,
}, async t => {
  const { write, until, reports } = await host(t);
  write("simwren.ts", `throw new Error("private detail");\n${entry}`);
  const thrown = await until(status => !status.building && !status.build.ok);
  assert.equal(thrown.build.code, "game");
  assert.match(thrown.build.nextStep ?? "", /last successful build keeps running/);
  assert.doesNotMatch(JSON.stringify(thrown), /private detail/);
  const report = reports.find(event => !event.ok && event.code === "game");
  assert(report && !report.ok);
  assert.match(report.diagnostics ?? "", /Error: private detail\nat \.\/simwren\.ts(\?watch-test=\d+)?:1:7/);
  write("simwren.ts", entry);
  await until(status => status.generation === 2);

  write("assets.json", '{"version":1,"assets":[{"name":"x","type":"image","file":"missing.png"}]}');
  const assets = await until(status => !status.building && !status.build.ok);
  assert.equal(assets.build.code, "assets");
  assert.equal(assets.generation, 2);
  write("assets.json", '{"version":1,"assets":[]}');
  const fixed = await until(status => status.generation === 3);
  assert.equal(fixed.build.ok, true);
});

async function raw(port: number, text: string) {
  const socket = connect(port, "127.0.0.1");
  await once(socket, "connect");
  socket.end(text);
  let response = "";
  for await (const chunk of socket) response += chunk;
  return response.split("\r\n")[0];
}

test("the front server refuses wrong hosts and foreign origins and survives invalid paths", {
  timeout: 60000,
}, async t => {
  const { watch } = await host(t);
  const port = watch.port;
  assert.equal(
    await raw(port, `GET // HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`),
    "HTTP/1.1 404 Not Found",
  );
  assert.equal(
    await raw(port, `GET //[ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`),
    "HTTP/1.1 404 Not Found",
  );
  for (const path of ["/simwren-dev/events", "/play"]) {
    for (const headers of [{ Host: `other.invalid:${port}` }, { Origin: "https://example.invalid" }]) {
      const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
      const outcome = await Promise.race([
        once(socket, "unexpected-response").then(([req, response]) => {
          req.destroy();
          return response.statusCode;
        }),
        once(socket, "close").then(([code]) => code),
      ]);
      // The room accepts the upgrade and then closes a foreign origin with 1008.
      assert(outcome === 403 || outcome === 1008, `${path} ${JSON.stringify(headers)} ${outcome}`);
    }
  }
  const page = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  const status = watch.status();
  assert.equal(
    page,
    `${html}<script type="module" src="/simwren-dev/devtools/overlay.js" data-simwren-boot="${status.boot}" data-simwren-generation="1"></script>`,
  );
});

test("--no-overlay keeps the page bytes and --no-watch reports that edits do not rebuild", {
  timeout: 60000,
}, async t => {
  const { watch } = await host(t, { overlay: false, watch: false });
  const page = await (await fetch(`http://127.0.0.1:${watch.port}/`)).text();
  assert.equal(page, readFileSync("index.html", "utf8"));
  assert.equal(watch.status().watching, false);
});
