// The watch host in this process. Each test changes the working directory, so this file runs alone.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { assetFailure } from "../src/cli/project.ts";
import { gameFailure } from "../src/cli/commands.ts";
import { buildProject, maxStaleBuilds, startWatchHost, type WatchOptions } from "../src/dev.ts";
import type { DevStatus } from "../src/devtools/model.ts";
import type { Project } from "../src/project.ts";
import { devEvents } from "./dev-events.ts";
import { config, entry, fixture, game, html } from "./project-fixture.ts";

const start = process.cwd();

async function host(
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

test("a changed, deleted or newly declared asset rebuilds and the room serves its new bytes", {
  timeout: 60000,
}, async t => {
  const list = (...files: string[]) =>
    JSON.stringify({
      version: 1,
      assets: files.map(file => ({ name: file.slice(4, -4), type: "image", file })),
    });
  const { write, file, until, watch } = await host(t, {}, ({ write, file }) => {
    mkdirSync(file("art"));
    write("art/hero.png", "first");
    write("assets.json", list("art/hero.png"));
  });
  const asset = async (name: string) => (await fetch(`http://127.0.0.1:${watch.port}/assets/${name}`)).text();
  assert.equal(await asset("hero"), "first");
  write("art/hero.png", "second");
  const changed = await until(status => status.generation === 2);
  assert.deepEqual(changed.changed, ["art/hero.png"]);
  assert.equal(await asset("hero"), "second");

  rmSync(file("art/hero.png"));
  const missing = await until(status => !status.building && !status.build.ok);
  assert.equal(missing.build.code, "assets");
  assert.match(missing.build.reason ?? "", /Missing file art\/hero\.png/);
  assert.equal(await asset("hero"), "second");
  write("art/hero.png", "third");
  await until(status => status.generation === 3);
  assert.equal(await asset("hero"), "third");

  // A file that a new list declares rebuilds from then on.
  write("art/boss.png", "boss");
  write("assets.json", list("art/hero.png", "art/boss.png"));
  await until(status => status.generation === 4 && !status.building);
  assert.equal(await asset("boss"), "boss");
  write("art/boss.png", "boss two");
  await until(status => status.generation === 5);
  assert.equal(await asset("boss"), "boss two");
});

test("after a failed build, the missing module or config file rebuilds when it appears", {
  timeout: 60000,
}, async t => {
  const { write, until, loaded } = await host(t, {}, ({ write, file }) => {
    mkdirSync(file("levels"));
    mkdirSync(file("config"));
    write("config/base.json", JSON.stringify({ compilerOptions: { resolveJsonModule: true } }));
    write("tsconfig.json", JSON.stringify({ ...config, extends: "./config/base.json" }));
  });
  // The import names a level file that does not exist yet.
  write(
    "simwren.ts",
    `import level from "./levels/two.json" with { type: "json" };\n${entry.replace('rulesRevision: "1"', "rulesRevision: level.name")}`,
  );
  const failed = await until(status => !status.building && !status.build.ok);
  assert.match(failed.build.message ?? "", /^TS2307:/);
  write("levels/two.json", '{"name":"two"}');
  const fixed = await until(status => status.generation === 2);
  assert.deepEqual(fixed.changed, ["levels/two.json"]);
  assert.equal(loaded.at(-1), "two");

  // A config that tsconfig.json extends is a build input too.
  write("config/base.json", JSON.stringify({ compilerOptions: { resolveJsonModule: true, noSuch: 1 } }));
  const extended = await until(status => !status.building && !status.build.ok);
  assert.deepEqual(extended.changed, ["config/base.json"]);
  write("config/base.json", JSON.stringify({ compilerOptions: { resolveJsonModule: true } }));
  await until(status => status.generation === 3);
});

test("declarations that tsc writes inside the project do not start another build", {
  timeout: 60000,
}, async t => {
  const { write, until, settle, file } = await host(t, {}, ({ write }) => {
    write(
      "tsconfig.json",
      JSON.stringify({
        ...config,
        compilerOptions: { ...config.compilerOptions, declaration: true, declarationDir: "types" },
      }),
    );
  });
  assert.equal(readFileSync(file("types/game.d.ts"), "utf8").length > 0, true);
  write("simwren.ts", revision("2"));
  await until(status => status.generation === 2);
  const settled = await settle();
  assert.equal(settled.generation, 2);
  assert.equal(settled.attempt, 2);
});

test("a build that its own tools keep changing stops after a few attempts and says so", {
  timeout: 60000,
}, async t => {
  let writes = 0;
  const { write, until, reports, settle, loaded } = await host(t, {
    compiled() {
      // A tool rewrites a source after every compile, so each build is stale before it can run.
      if (writes < maxStaleBuilds) write("game.ts", `${game}\n// ${++writes}\n`);
    },
  });
  write("simwren.ts", revision("2"));
  const stuck = await until(status => !status.building && !status.build.ok);
  assert.equal(stuck.generation, 1);
  assert.equal(stuck.build.code, "build");
  assert.match(stuck.build.reason ?? "", new RegExp(`each of ${maxStaleBuilds} builds in a row`));
  assert.match(stuck.build.nextStep ?? "", /last successful build keeps running/);
  assert(reports.some(event => !event.ok && /in a row/.test(event.reason)));
  // The next save builds again.
  const { generation } = await settle();
  write("simwren.ts", revision("3"));
  await until(status => status.generation > generation && !status.building);
  assert.equal(loaded.at(-1), "3");
});

for (const orphan of [false, true]) {
  test(orphan
    ? "close stops a Unix compiler worker after its launcher exits"
    : "close stops an active compiler and removes its process listeners", {
    timeout: 30000,
    skip: orphan && process.platform === "win32",
  }, async t => {
    const signals = ["SIGINT", "SIGTERM"] as const;
    const listeners = () => signals.map(signal => process.listenerCount(signal));
    const before = listeners();
    const { watch, file, write, reports } = await host(t);
    // Replace only the fixture's link, never the checkout compiler.
    rmSync(file("node_modules/typescript"));
    mkdirSync(file("node_modules/typescript/bin"), { recursive: true });
    write(
      "node_modules/typescript/bin/tsc",
      `
    import { execFileSync, spawn } from "node:child_process";
    ${orphan ? "spawn" : "execFileSync"}(process.execPath, ["-e", \`
    const { writeFileSync, renameSync } = require("node:fs");
    writeFileSync("compiler.tmp", String(process.argv[1]));
    renameSync("compiler.tmp", "compiler.pid");
    setTimeout(() => writeFileSync("natural.exit", "compiler completed"), 3000);
    \`, String(process.pid)], { stdio: "inherit" })${orphan ? ".unref()" : ""};
  `,
    );
    write("simwren.ts", revision("2"));
    while (!existsSync(file("compiler.pid"))) await delay(20, undefined, { signal: t.signal });
    const pid = Number(readFileSync(file("compiler.pid"), "utf8"));
    if (orphan) {
      while (true) {
        try {
          process.kill(pid, 0);
        } catch (error) {
          assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
          break;
        }
        await delay(20, undefined, { signal: t.signal });
      }
    }
    await watch.close();
    assert(!existsSync(file("natural.exit")));
    assert.deepEqual(listeners(), before);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.deepEqual(reports, []);
  });
}

test("a late import failure cannot report after close", { timeout: 30000 }, async t => {
  let rejectLoad!: (error: Error) => void;
  const timers = t.mock.method(globalThis, "setTimeout");
  const cleared = t.mock.method(globalThis, "clearTimeout");
  const { watch, reports, write } = await host(t, {
    loadTimeoutMs: 12345,
    load: () =>
      new Promise((_, reject) => {
        rejectLoad = reject;
      }),
  });
  write("simwren.ts", revision("2"));
  while (!rejectLoad) await delay(20, undefined, { signal: t.signal });
  await watch.close();
  const deadline = timers.mock.calls.find(call => call.arguments[1] === 12345)?.result;
  assert(deadline && cleared.mock.calls.some(call => call.arguments[0] === deadline));
  rejectLoad(new Error("late import"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reports, []);
});

test("an edit during import discards the stale room before publication", { timeout: 30000 }, async t => {
  let first = true;
  const { load, loaded, write, reports, until, settle } = await host(t, {
    async load(key) {
      const candidate = await load(key);
      if (first) {
        first = false;
        write("simwren.ts", revision("3"));
        // Let the file event reach the watcher before the debounce timer fires.
        await delay(30);
      }
      return candidate;
    },
  });
  write("simwren.ts", revision("2"));
  await until(status => status.generation === 2);
  assert.equal((await settle()).generation, 2);
  assert.deepEqual(loaded, ["1", "2", "3"]);
  assert.deepEqual(reports, [{ ok: true, generation: 2 }]);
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

test("a failed first room releases the developer interval", async t => {
  const intervals = t.mock.method(globalThis, "setInterval");
  const cleared = t.mock.method(globalThis, "clearInterval");
  await assert.rejects(
    host(t, {}, ({ write }) => write("assets.json", "{")),
    /assets/i,
  );
  const timer = intervals.mock.calls.find(call => call.arguments[1] === 1000)?.result;
  assert(timer && cleared.mock.calls.some(call => call.arguments[0] === timer));
});

test("a new JSON input gets a full checked build before import", { timeout: 30000 }, async t => {
  const { write, until, loaded, file } = await host(t, {}, ({ write }) => {
    write(
      "tsconfig.json",
      JSON.stringify({ ...config, compilerOptions: { ...config.compilerOptions, resolveJsonModule: true } }),
    );
    write("level.json", '{"name":"safe"}');
  });
  // Change the newly imported JSON after tsc reads it but before it reports its file list.
  rmSync(file("node_modules/typescript"));
  mkdirSync(file("node_modules/typescript/bin"), { recursive: true });
  write(
    "node_modules/typescript/bin/tsc",
    `
    import { spawnSync } from "node:child_process";
    import { existsSync, writeFileSync } from "node:fs";
    const result = spawnSync(process.execPath, [${JSON.stringify(resolve(start, "node_modules/typescript/bin/tsc"))}, ...process.argv.slice(2)], { stdio: "inherit" });
    if (!existsSync("updated")) {
      writeFileSync("updated", "");
      writeFileSync("level.json", '{"name":42}');
    }
    process.exitCode = result.status;
  `,
  );
  write(
    "simwren.ts",
    `import level from "./level.json" with { type: "json" };\n${entry.replace('rulesRevision: "1"', "rulesRevision: level.name")}`,
  );
  const result = await until(status => !status.building && status.attempt > 1);
  assert.equal(result.build.ok, false);
  assert.equal(result.build.code, "build");
  assert.deepEqual(loaded, ["1"]);
});
