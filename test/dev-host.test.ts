import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { createServer, get } from "node:http";
import { createInterface } from "node:readline";
import test, { suite } from "node:test";
import { WebSocket } from "ws";
import { acceptsHost } from "../src/server.ts";
import { earlyScripts, startDevHost } from "../src/dev.ts";
import { defineProject } from "../src/project.ts";

import { entry, linkedFixture as fixture, game, html, trace as recorded } from "./project-fixture.ts";
import { overlayTag } from "./dev-routes.ts";
import { startDev } from "./dev-process.ts";

test("the dev helper supports an explicit port and closes on bind failure", { timeout: 5000 }, async t => {
  const project = defineProject(
    {
      slots: 1,
      tickMs: 100,
      initial: () => 0,
      accepts: (v): v is number => v === 1,
      step: () => 0,
    },
    { gameId: "counter", rulesRevision: "1", bots: [() => null], maxTicks: 0, done: () => true },
  );
  const room = { ...project, createHost: () => project.createHost({}) };
  const host = await startDevHost(room);
  try {
    await assert.rejects(startDevHost(room, host.port), { code: "EADDRINUSE" });
  } finally {
    await host.close();
  }
  const restarted = await startDevHost(room, host.port);
  t.after(() => restarted.close());
  assert.equal(restarted.port, host.port);
});
test("linked SDK copies share the local Host policy including HTTP default ports", async t => {
  const server = createServer();
  const sdk = await import(new URL("../src/server.ts?linked", import.meta.url).href);
  sdk.requireLocalHost(server);
  let port = 80;
  t.mock.method(server, "address", () => ({ port, address: "127.0.0.1", family: "IPv4" }));
  for (const name of ["127.0.0.1", "localhost", "LOCALHOST", "localhost:80", "127.0.0.1:80"])
    assert(acceptsHost(server, name));
  for (const name of [undefined, "localhost:81", "other.invalid:80"]) assert(!acceptsHost(server, name));
  port = 8080;
  assert(!acceptsHost(server, "127.0.0.1"));
  assert(!acceptsHost(server, "localhost"));
  assert(acceptsHost(server, "localhost:8080"));
});

test("a selected address replaces the loopback names, also for a linked SDK copy", async t => {
  const server = createServer();
  const sdk = await import(new URL("../src/server.ts?linked", import.meta.url).href);
  sdk.requireLocalHost(server);
  sdk.permitAddress(server, "192.0.2.7");
  let port = 80;
  t.mock.method(server, "address", () => ({ port, address: "192.0.2.7", family: "IPv4" }));
  for (const name of ["192.0.2.7", "192.0.2.7:80"]) assert(acceptsHost(server, name));
  for (const name of [undefined, "127.0.0.1", "localhost:80", "192.0.2.8", "192.0.2.7.invalid"])
    assert(!acceptsHost(server, name));
  port = 3177;
  assert(acceptsHost(server, "192.0.2.7:3177"));
  assert(!acceptsHost(server, "192.0.2.7"));
});

// Each test has its own project and process, and most of its time is a wait.
suite("dev", { concurrency: 3 }, () => {
  test("dev serves four assets and a private room and releases its port on shutdown", {
    timeout: 30000,
  }, async t => {
    const { cwd, file, bin, start: command, write, stubCompiler } = fixture(t);
    write("game.ts", game.replace("String(slot)", "String(slot) + ':' + _state.hidden"));
    const child = spawn(process.execPath, [bin, "dev", "--port", "0", "--json"], { cwd });
    const exited = once(child, "close");
    t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
    const clients: WebSocket[] = [];
    const options = { signal: t.signal };
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    try {
      const lines = createInterface({ input: child.stdout });
      const [line] = await Promise.race([
        once(lines, "line", options),
        exited.then(() => assert.fail(stderr)),
      ]);
      const { port, url, ...ready } = JSON.parse(line);
      assert.equal(url, `http://127.0.0.1:${port}/`);
      assert.deepEqual(ready, { ok: true, ready: true });
      assert(Number.isInteger(port) && port > 0);
      const host = "127.0.0.1:" + port;
      // The installed package reports its own version, not that of the game.
      const { version } = JSON.parse(readFileSync("package.json", "utf8"));
      assert.deepEqual((await command(["--version"])).result, { ok: true, version });
      // The first build is complete. The second command only needs to reach the port.
      stubCompiler();
      const occupied = await command(["dev", "--port=" + port], 1);
      assert.equal(occupied.result.code, "listen");
      assert(occupied.result.reason.includes(String(port)));
      const headers = { Host: "other.invalid:" + port };
      const request = get("http://" + host + "/", { headers, ...options });
      const [response] = await once(request, "response", options);
      response.resume();
      assert.equal(response.statusCode, 403);
      const unexpected = new WebSocket("ws://" + host + "/play", { headers });
      clients.push(unexpected);
      const [policy] = await once(unexpected, "close", options);
      clients.pop();
      assert.equal(policy, 1008);
      const scripts = readFileSync(file("dist/client.js"), "utf8");
      assert.match(scripts, /from "simwren\/client"/);
      const connection = readFileSync(file("node_modules/simwren/dist/src/client/connection.js"), "utf8");
      const ui = readFileSync(file("node_modules/simwren/dist/src/client/ui.js"), "utf8");
      const level = readFileSync(file("node_modules/simwren/dist/src/level.js"), "utf8");
      assert.doesNotMatch(level, /node:|^import /m);
      const predict = readFileSync(file("node_modules/simwren/dist/src/predict.js"), "utf8");
      const input = readFileSync(file("node_modules/simwren/dist/src/input.js"), "utf8");
      assert.doesNotMatch(input, /node:|^import /m);
      const physics = readFileSync(file("node_modules/simwren/dist/src/physics.js"), "utf8");
      assert.doesNotMatch(physics, /node:|^import /m);
      assert.doesNotMatch(predict, /node:|^import /m);
      assert.doesNotMatch(ui, /node:|^import /m);
      assert.doesNotMatch(connection, /node:|^import /m);
      const page = await fetch("http://" + host + "/", options);
      assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
      const text = await page.text();
      const start = earlyScripts + html;
      assert(text.startsWith(start));
      assert.match(text.slice(start.length), overlayTag(1));
      for (const [path, type, body] of [
        ["/client.js", "text/javascript", scripts],
        ["/simwren-client.js", "text/javascript", connection],
        ["/simwren-ui.js", "text/javascript", ui],
        ["/simwren-ui.js?x", "text/javascript", ui],
        ["/simwren-level.js", "text/javascript", level],
        ["/simwren-predict.js", "text/javascript", predict],
        ["/simwren-input.js", "text/javascript", input],
        ["/simwren-physics.js", "text/javascript", physics],
      ] as const) {
        const response = await fetch("http://" + host + path, options);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-type"), type + "; charset=utf-8");
        assert.equal(await response.text(), body);
      }
      for (const path of [
        "/index.html",
        "/game.js",
        "/dist/game.js",
        "/simwren.ts",
        "/client.ts",
        "/src/level.js",
        "/src/predict.js",
        "/src/client/ui.js",
        "/package.json",
        "/.simwren/traces/match.json",
      ]) {
        const response = await fetch("http://" + host + path, options);
        assert.equal(response.status, 404);
        assert.equal(await response.text(), "");
      }
      for (const slot of [0, 1]) {
        const socket = new WebSocket("ws://" + host + "/play");
        clients.push(socket);
        const [raw] = await once(socket, "message", options);
        assert.deepEqual(JSON.parse(raw.toString()), {
          slot,
          connected: [true, slot === 1],
          state: slot + ":0",
          tick: 0,
          ack: 0,
        });
      }
      const updates = clients.map(async (peer, slot) => {
        for (;;) {
          const [raw] = await once(peer, "message", options);
          const { state } = JSON.parse(raw.toString());
          if (state === slot + ":1") return;
          assert.equal(state, slot + ":0");
        }
      });
      clients[0]?.send("1");
      await Promise.all(updates);
      const closed = clients.map(peer => once(peer, "close", options));
      child.kill("SIGTERM");
      for (const [code] of await Promise.all(closed)) assert.equal(code, 1001);
      assert.deepEqual(await exited, [0, null]);
      assert.match(stderr, /project loaded/);
    } finally {
      for (const peer of clients) peer.terminate();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    }
  });

  for (const args of [
    ["dev", "--port=0"],
    ["screenshot", "cancel.png"],
  ])
    test("a stop during compilation also stops the local compiler for " + args[0], {
      timeout: 10000,
      skip: process.platform === "win32",
    }, async t => {
      const { cwd, bin, file, stubCompiler } = fixture(t);
      stubCompiler(
        `import {writeFileSync,renameSync} from "node:fs";writeFileSync("compiler.tmp",String(process.pid));renameSync("compiler.tmp","compiler.pid");setInterval(()=>{},1000);`,
      );
      const child = spawn(process.execPath, [bin, ...args, "--json"], { cwd });
      const exited = once(child, "close", { signal: t.signal });
      let pid: number | undefined;
      try {
        // Read the compiler PID from a marker written by our own fixture, since the CLI captures stderr.
        while (!existsSync(file("compiler.pid"))) await setTimeout(20, undefined, { signal: t.signal });
        pid = Number(readFileSync(file("compiler.pid"), "utf8"));
        assert(Number.isInteger(pid) && pid > 1);
        child.kill("SIGTERM");
        await exited;
        assert.throws(() => process.kill(pid as number, 0), { code: "ESRCH" });
        pid = undefined;
      } finally {
        child.kill("SIGKILL");
        if (pid && pid > 1) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            /* already closed */
          }
        }
      }
    });

  test("dev rejects cross-origin and invalid debugger requests", { timeout: 30000 }, async t => {
    const { cwd, bin, stubCompiler } = fixture(t);
    stubCompiler();
    const { child, exited, port } = await startDev(t, cwd, bin);
    try {
      const dev = `http://127.0.0.1:${port}/simwren-dev/`;
      const post = (path: string, body: string, headers: Record<string, string>) =>
        fetch(dev + path, { method: "POST", body, headers });
      const trace = readFileSync("test/fixtures/seed-dash.json", "utf8");
      const json = { "Content-Type": "application/json" };
      for (const headers of [
        { "Content-Type": "text/plain" },
        { ...json, Origin: "https://example.invalid" },
        { ...json, Origin: "null" },
        { ...json, "Sec-Fetch-Site": "cross-site" },
      ]) {
        const response = await post("trace", trace, headers);
        assert.equal(response.status, 403);
        assert.equal((await response.json()).code, "request");
      }
      const other = get(`${dev}status`, { headers: { Host: `other.invalid:${port}` } });
      const [refused] = await once(other, "response");
      refused.resume();
      assert.equal(refused.statusCode, 403);
      assert.equal((await fetch(`${dev}tick?n=0`)).status, 400);
      assert.equal((await fetch(`${dev}tick?trace=0&n=0`)).status, 409);
      assert.equal((await post("replay", '{"trace":"0"}', json)).status, 409);
      const invalid = await post("trace", JSON.stringify({ version: 2 }), json);
      assert.equal(invalid.status, 400);
      assert.deepEqual(await invalid.json(), {
        ok: false,
        code: "trace",
        reason: "Invalid trace at $.version: unsupported version 2, expected 1.",
        nextStep: "Use a valid version 1 trace.",
        path: "$.version",
      });
      assert.equal((await post("trace", "{", json)).status, 400);
      const opened = await post("trace", trace, json);
      assert.equal(opened.status, 200);
      const { trace: id } = await opened.json();
      for (const tick of ["52", "-1", "1.5", "", "x"]) {
        const response = await fetch(`${dev}tick?trace=${id}&n=${tick}`);
        assert.equal(response.status, 400);
        assert.match((await response.json()).nextStep, /from 0 to 51/);
      }
      // A trace from another game cannot run in this project.
      const replay = await (await post("replay", JSON.stringify({ trace: id }), json)).json();
      assert.equal(replay.code, "unknown-game");
      assert.equal((await fetch(`${dev}unknown`)).status, 404);
      assert.equal((await fetch(`${dev}status`, { method: "POST" })).status, 404);
      assert.equal((await fetch(`${dev}events`)).status, 426);
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  });

  test("dev --no-overlay serves the page unchanged and --no-watch keeps the first build", {
    timeout: 30000,
  }, async t => {
    const { cwd, bin, write, stubCompiler } = fixture(t);
    stubCompiler();
    const { child, exited, port, until, waitForStderr } = await startDev(t, cwd, bin, [
      "--no-overlay",
      "--no-watch",
    ]);
    try {
      const page = async () => (await fetch(`http://127.0.0.1:${port}/`)).text();
      assert.equal(await page(), html);
      const status = await until();
      assert.equal(status.watching, false);
      // A watcher would start a build after 100 ms.
      write("index.html", `${html}<!-- edited -->`);
      await setTimeout(1000);
      const later = await (await fetch(`http://127.0.0.1:${port}/simwren-dev/status`)).json();
      assert.deepEqual([later.generation, later.attempt, later.building], [1, 1, false]);
      assert.equal(await page(), html);
      // stderr shows control characters of a page error as text, and page text cannot start a line.
      const response = await fetch(`http://127.0.0.1:${port}/simwren-dev/client-error`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          boot: status.boot,
          generation: 1,
          message: "a\u001b[2J\u202e\nReloaded build 9.",
          file: "dist/client.js",
          line: 2,
          source: "b\u009b\r\nReloaded build 9.",
        }),
      });
      assert.deepEqual(await response.json(), { ok: true, recorded: true });
      const stderr = await waitForStderr(/The page has an error\. .*\n/);
      assert(
        stderr.endsWith(
          [
            "Page error: a\\u{1b}[2J\\u{202e} Reloaded build 9.",
            "    at dist/client.js:2",
            "    > b\\u{9b} Reloaded build 9.",
            "The page has an error. Fix the game code and restart dev.",
            "",
          ].join("\n"),
        ),
        JSON.stringify(stderr),
      );
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  });

  test("dev and rooms exit after a stop signal despite open project handles", { timeout: 45000 }, async t => {
    // `stopped` runs when the room host stops.
    async function stop(command: string, signal: NodeJS.Signals, open = "", stopped = "") {
      const { cwd, bin, write, stubCompiler } = fixture(t);
      stubCompiler();
      const project = entry.replace("export default", "const project =");
      write(
        "simwren.ts",
        `${project}
${open}
const createRoomHost: NonNullable<typeof project.createRoomHost> = (files, options) => {
  const host = project.createRoomHost!(files, options);
  const { stop } = host.rooms;
  return { ...host, rooms: { ...host.rooms, async stop() { await stop(); ${stopped} } } };
};
export default { ...project, createRoomHost };
`,
      );
      const child = spawn(process.execPath, [bin, command, "--port", "0", "--json"], { cwd });
      const exited = once(child, "close");
      t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
      let stderr = "";
      child.stderr.on("data", chunk => {
        stderr += chunk;
      });
      const lines = createInterface({ input: child.stdout });
      const [line] = await Promise.race([
        once(lines, "line", { signal: t.signal }),
        exited.then(() => assert.fail(stderr)),
      ]);
      assert.equal(JSON.parse(line).ready, true, stderr);
      child.kill(signal);
      // Closing takes at most about one second here and the grace period two.
      const timeout = globalThis.setTimeout(() => child.kill("SIGKILL"), 10000);
      try {
        return { exit: await exited, stderr };
      } finally {
        clearTimeout(timeout);
      }
    }
    const interval = "setInterval(() => {}, 1000);";
    const [dev, rooms, failed] = await Promise.all([
      stop("dev", "SIGTERM", interval),
      // The final work of a room host outlasts the grace period and still completes. Nothing else stays open.
      stop(
        "rooms",
        "SIGINT",
        "",
        'await new Promise(resolve => setTimeout(resolve, 2500)); console.error("saved");',
      ),
      stop("rooms", "SIGTERM", interval, 'throw new Error("write failed");'),
    ]);
    assert.deepEqual(dev.exit, [0, null], dev.stderr);
    assert.deepEqual(rooms.exit, [0, null], rooms.stderr);
    assert.match(rooms.stderr, /saved/);
    assert.deepEqual(failed.exit, [1, null], failed.stderr);
    assert.match(failed.stderr, /The host did not stop cleanly\.[\s\S]*write failed/);
  });

  test("dev names the error of a failed reload and a failed replay once each and hides both from the page", {
    timeout: 30000,
  }, async t => {
    const { cwd, bin, write, stubCompiler } = fixture(t);
    stubCompiler();
    const thrown = (name: string) =>
      `function ${name}(): never { throw new Error("${name} detail\\u001b[31m"); }\n`;
    write("game.ts", thrown("rule") + game.replace("s.hidden +", "rule() + s.hidden +"));
    const { child, exited, port, until, waitForStderr, stderr } = await startDev(t, cwd, bin);
    try {
      const dev = `http://127.0.0.1:${port}/simwren-dev/`;
      const post = async (path: string, body: string) =>
        (
          await fetch(dev + path, { method: "POST", body, headers: { "Content-Type": "application/json" } })
        ).json();
      const { trace } = await post("trace", recorded);
      const replay = await post("replay", JSON.stringify({ trace }));
      assert.equal(replay.code, "game");
      assert.doesNotMatch(JSON.stringify(replay), /rule detail/);
      await waitForStderr(/Error: rule detail\\u\{1b\}\[31m\nat rule \(\.\/game\.ts:1:/);

      write("simwren.ts", `${thrown("reload")}${entry}\nreload();`);
      const failed = await until(status => !status.building && !status.build.ok);
      assert.doesNotMatch(JSON.stringify(failed), /reload detail/);
      await waitForStderr(
        /Error: reload detail\\u\{1b\}\[31m\nat reload \(\.\/simwren\.ts:1:\d+\)\nCannot load or run/,
      );
      child.kill("SIGTERM");
      await exited;
      for (const name of ["rule", "reload"])
        assert.equal(stderr().split(`${name} detail`).length, 2, stderr());
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await exited;
    }
  });
});
