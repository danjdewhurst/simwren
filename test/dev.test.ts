import { roomCli } from "./room-cli.ts";
import { writeMedia } from "../examples/assets/media.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, cpSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { createServer, get } from "node:http";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { acceptsHost } from "../src/server.ts";
import { startDevHost } from "../src/dev.ts";
import { defineProject } from "../src/project.ts";
import type { DevStatus } from "../src/devtools/model.ts";

import { client, config, entry, fixture, game, html } from "./project-fixture.ts";
import { assertNoDevRoutes, overlayTag } from "./dev-routes.ts";
import { devEvents } from "./dev-events.ts";

test("check uses strict TypeScript, bounded bots and replay before it reports success", t => {
  const { run, write } = fixture(t);
  const checked = run(["check"]);
  assert.deepEqual(checked.result, {
    ok: true,
    gameId: "consumer",
    ticks: 1,
    repeatable: true,
    report: { complete: true },
  });
  assert.match(checked.stderr, /project loaded/);

  write("simwren.ts", entry.replace("Number(view) + 1", "Number(view) + 2"));
  const invalid = run(["check"], 1).result;
  assert.equal(invalid.code, "input");
  assert.equal(invalid.tick, 1);
  assert.match(invalid.reason, /slot 0/);
  write("simwren.ts", entry.replace("maxTicks: 2", "maxTicks: 0"));
  assert.equal(run(["check"], 1).result.code, "budget");
  write("simwren.ts", entry.replace("state.hidden === 1 })", "Number.NaN })"));
  assert.match(run(["check"], 1).result.reason, /summary\.report\.complete/);
  write("simwren.ts", entry);
  write("game.ts", "let count = 0;\n" + game.replace("s.hidden +", "count++ + s.hidden +"));
  assert.equal(run(["check"], 1).result.code, "repeatability");
});

test("check and dev refuse stale builds and keep compiler output off stdout", t => {
  const { run, write, file } = fixture(t);
  mkdirSync(file("dist"));
  write("dist/client.js", "stale");
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { ...config.compilerOptions, strict: false, noImplicitAny: false, noCheck: true },
    }),
  );
  write("client.ts", "export function fail(x) { return x; }");
  for (const command of [["check"], ["dev", "--port", "0"]]) {
    const { result, stderr } = run(command, 1);
    assert.equal(result.code, "build");
    assert.match(stderr, /client.ts.*TS7006/);
    assert.doesNotMatch(stderr, /project loaded/);
    assert.equal(readFileSync(file("dist/client.js"), "utf8"), "stale");
  }
  write("client.ts", client);
  write("tsconfig.json", JSON.stringify({ ...config, exclude: ["client.ts"] }));
  assert.match(run(["dev", "--port=0"], 1).result.reason, /client\.ts/);
  mkdirSync(file("src"));
  for (const name of ["client.ts", "game.ts", "simwren.ts"]) cpSync(file(name), file("src/" + name));
  write("simwren.ts", "const x:string=1;\n" + entry);
  write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { ...config.compilerOptions, rootDir: "src" }, include: ["src"] }),
  );
  const nested = run(["check"], 1);
  assert.equal(nested.result.code, "build");
  assert.doesNotMatch(nested.stderr, /project loaded/);
  write("simwren.ts", entry);
  write(
    "tsconfig.json",
    JSON.stringify({
      ...config,
      include: ["*.ts"],
      compilerOptions: { ...config.compilerOptions, noEmit: true },
    }),
  );
  assert.match(run(["check"], 1).result.reason, /dist\/client.js/);
  for (const name of ["client.ts", "game.ts", "simwren.ts", "index.html", "tsconfig.json", "package.json"]) {
    const original = readFileSync(file(name), "utf8");
    rmSync(file(name));
    assert(run(["dev", "--port=0"], 1).result.reason.includes(name));
    write(name, original);
  }
  rmSync(file("node_modules/typescript"));
  assert.match(run(["check"], 1).result.nextStep, /typescript@7/);
  for (const name of ["dev", "check"]) assert.match(run([name, "--help"]).result.help, /--json/);
  for (const value of ["-1", "1.5", "65536", "0x80", "1e2"]) {
    assert.equal(run(["dev", "--port=" + value], 2).result.code, "usage");
  }
  assert.equal(run(["check", "--port=0"], 2).result.code, "usage");
});

test("dev serves four assets and a private room and releases its port on shutdown", {
  timeout: 30000,
}, async t => {
  const { cwd, file, bin, run, write } = fixture(t);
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
    const [line] = await Promise.race([once(lines, "line", options), exited.then(() => assert.fail(stderr))]);
    const { port, ...ready } = JSON.parse(line);
    assert.deepEqual(ready, { ok: true, ready: true });
    assert(Number.isInteger(port) && port > 0);
    const host = "127.0.0.1:" + port;
    const occupied = run(["dev", "--port=" + port], 1);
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
    assert.doesNotMatch(predict, /node:|^import /m);
    assert.doesNotMatch(ui, /node:|^import /m);
    assert.doesNotMatch(connection, /node:|^import /m);
    const page = await fetch("http://" + host + "/", options);
    assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
    const text = await page.text();
    assert(text.startsWith(html));
    assert.match(text.slice(html.length), overlayTag(1));
    for (const [path, type, body] of [
      ["/client.js", "text/javascript", scripts],
      ["/simwren-client.js", "text/javascript", connection],
      ["/simwren-ui.js", "text/javascript", ui],
      ["/simwren-level.js", "text/javascript", level],
      ["/simwren-predict.js", "text/javascript", predict],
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
      "/client.js?x",
      "/simwren-ui.js?x",
      "/simwren-level.js?x",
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

test("dev and rooms serve declared assets by name and report an invalid asset list", {
  timeout: 30000,
}, async t => {
  const { cwd, file, bin, run, write } = fixture(t);
  writeMedia(cwd);
  write("assets.json", readFileSync("examples/assets/assets.json", "utf8"));
  for (const command of ["dev", "rooms"]) {
    const child = spawn(process.execPath, [bin, command, "--port", "0", "--json"], { cwd });
    const exited = once(child, "close");
    t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    try {
      const lines = createInterface({ input: child.stdout });
      const [line] = await Promise.race([
        once(lines, "line", { signal: t.signal }),
        exited.then(() => assert.fail(stderr)),
      ]);
      const { port, ...ready } = JSON.parse(line);
      assert.deepEqual(
        ready,
        { ok: true, ready: true, ...(command === "rooms" ? { rooms: "private" } : {}) },
        stderr,
      );
      const base = "http://127.0.0.1:" + port;
      // Only dev serves developer routes. Private rooms answer them like any unknown path.
      if (command === "dev") {
        assert.match(await (await fetch(base + "/")).text(), overlayTag(1));
        for (const path of [
          "status",
          "debugger",
          "devtools/overlay.js",
          "devtools/model.js",
          "testing/trace.js",
        ]) {
          const response = await fetch(base + "/simwren-dev/" + path);
          assert.equal(response.status, 200, path);
          await response.body?.cancel();
        }
      } else await assertNoDevRoutes(base);
      const loader = await fetch(base + "/simwren-assets.js");
      assert.equal(loader.headers.get("content-type"), "text/javascript; charset=utf-8");
      const source = readFileSync(file("node_modules/simwren/dist/src/client/assets.js"), "utf8");
      assert.equal(await loader.text(), source);
      assert.doesNotMatch(source, /node:|^import /m);
      const player = await fetch(base + "/simwren-audio.js");
      assert.equal(player.headers.get("content-type"), "text/javascript; charset=utf-8");
      const audio = readFileSync(file("node_modules/simwren/dist/src/client/audio.js"), "utf8");
      assert.equal(await player.text(), audio);
      assert.doesNotMatch(audio, /node:|^import /m);
      const predictor = await fetch(base + "/simwren-predict.js");
      assert.equal(predictor.headers.get("content-type"), "text/javascript; charset=utf-8");
      assert.equal(
        await predictor.text(),
        readFileSync(file("node_modules/simwren/dist/src/predict.js"), "utf8"),
      );
      const manifest = await (await fetch(base + "/simwren-assets.json")).json();
      assert.deepEqual(
        manifest.assets.map((asset: { name: string; url: string }) => asset.name + " " + asset.url),
        ["wren /assets/wren", "lamps /assets/lamps", "star /assets/star", "chime /assets/chime"],
      );
      for (const [name, path] of [
        ["wren", "assets/wren.png"],
        ["lamps", "assets/lamps.png"],
        ["star", "assets/star.ttf"],
        ["chime", "assets/chime.wav"],
      ] as const) {
        const response = await fetch(base + "/assets/" + name);
        assert.equal(response.status, 200);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(file(path)));
      }
      for (const path of ["/assets/hero", "/assets/wren.png", "/assets.json", "/assets/../assets.json"]) {
        assert.equal((await fetch(base + path)).status, 404, path);
      }
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  }

  // Each command that serves, checks or captures the game reports the field at fault before it starts a host.
  // Screenshot needs no browser for this: Playwright fails to load if the command reaches it.
  write("node_modules/playwright-core.js", "throw Error('unavailable');");
  const commands = [["check"], ["rooms", "--port", "0"], ["dev", "--port", "0"], ["screenshot", "view.png"]];
  const list = JSON.parse(readFileSync(file("assets.json"), "utf8"));
  write("assets.json", JSON.stringify({ ...list, assets: [...list.assets, list.assets[0]] }));
  for (const args of commands) {
    const duplicate = run(args, 1);
    assert.equal(duplicate.result.code, "assets", args[0]);
    assert.equal(duplicate.result.path, "$.assets[4].name");
    assert.match(
      duplicate.result.reason,
      /Duplicate asset name "wren" at \$\.assets\[0\] and \$\.assets\[4\]/,
    );
    assert.equal(duplicate.result.nextStep, "Give each asset a unique name.");
  }
  write("assets.json", JSON.stringify(list));
  rmSync(file("assets/chime.wav"));
  for (const args of commands) {
    const missing = run(args, 1);
    assert.equal(missing.result.code, "assets", args[0]);
    assert.equal(missing.result.path, "$.assets[3].file");
    assert.match(missing.result.reason, /Missing file assets\/chime\.wav for asset "chime"/);
    assert.match(missing.result.nextStep, /Add the file or correct its path in assets\.json/);
  }
  assert(!existsSync(file("view.png")));
  rmSync(file("assets.json"));
  assert.equal(run(["check"]).result.ok, true);
});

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
for (const args of [
  ["dev", "--port=0"],
  ["screenshot", "cancel.png"],
])
  test("a stop during compilation also stops the local compiler for " + args[0], {
    timeout: 10000,
    skip: process.platform === "win32",
  }, async t => {
    const { cwd, bin, file, write } = fixture(t);
    rmSync(file("node_modules/typescript"));
    mkdirSync(file("node_modules/typescript/bin"), { recursive: true });
    write(
      "node_modules/typescript/bin/tsc",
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

test("screenshot checks the request before it loads any game and explains missing browser tools", t => {
  const { run, write } = fixture(t);
  const help = run(["screenshot", "--help"]).result.help;
  assert.match(help, /--width/);
  assert(run(["--help"]).result.help.includes(help));
  for (const args of [
    [],
    ["bad.jpg"],
    ["ok.png", "--width=239"],
    ["ok.png", "--height=2561"],
    ["ok.png", "--width=2e3"],
    ["ok.png", "--url=http://example.invalid"],
  ]) {
    const { result, stderr } = run(["screenshot", ...args], 2);
    assert.equal(result.code, "usage");
    assert.doesNotMatch(stderr, /project loaded/);
  }
  // Force deterministic missing-browser errors even if the parent has a global Playwright install.
  write("node_modules/playwright-core.js", "throw Error('unavailable');");
  const { result } = run(["screenshot", "view.png"], 1);
  assert.equal(result.code, "browser");
  assert.match(result.nextStep, /CHROME_PATH/);
  write("client.ts", "const x:string=1;");
  assert.equal(run(["screenshot", "view.png"], 1).result.code, "build");
});

test("the installed rooms command builds the game and serves only the private client files", {
  timeout: 30000,
}, async t => {
  const { cwd, bin, write, run } = fixture(t);
  await roomCli(t, cwd, bin);
  assert.match(run(["rooms", "--help"]).result.help, /--port/);
  assert.equal(run(["rooms", "--port", "65536"], 2).result.code, "usage");
  assert.equal(run(["rooms", "--game", "tide-call"], 2).result.code, "usage");
  write(
    "simwren.ts",
    entry.replace("export default", "const project =") +
      "\nexport default {...project, createRoomHost: undefined};",
  );
  assert.equal(run(["rooms", "--port", "0"], 1).result.code, "project");
  write("client.ts", "const invalid:string = 1;");
  assert.equal(run(["rooms", "--port", "0"], 1).result.code, "build");
});

test("checkout rooms serves both examples with the same private admission and shutdown", {
  timeout: 15000,
}, async t => {
  for (const game of ["seed-dash", "tide-call"]) {
    await roomCli(t, process.cwd(), "examples/cli.ts", game);
  }
  const command = spawnSync(process.execPath, ["examples/cli.ts", "rooms", "--game", "other", "--json"], {
    encoding: "utf8",
    timeout: 5000,
  });
  assert.equal(command.status, 2);
  assert.equal(JSON.parse(command.stdout).code, "usage");
});

// Seed Dash as a standalone project records the same trace as the checkout fixture.
const seedDash = readFileSync("examples/seed-dash/game.ts", "utf8").replace("../../src/game.ts", "simwren");
const seedDashProject = `import { defineProject } from "simwren/project";
import { game } from "./game.ts";
export default defineProject(game, {
  gameId: "seed-dash",
  rulesRevision: "1",
  bots: [state => state.seed, (state, tick) => (tick % 3 === 1 ? state.seed : null)],
  maxTicks: 500,
  done: state => state.winner !== null,
});
`;
// The known regression: an extra point at tick 12 that disappears at tick 13.
const regression = `${seedDash}
const step = game.step;
game.step = (state, inputs) => {
  const next = step.call(game, state, inputs);
  const bird = next.birds[0];
  if (bird && next.tick === 12) bird.score++;
  if (bird && next.tick === 13) bird.score--;
  return next;
};
`;

type Status = DevStatus;

/** Start `simwren dev` in a fixture. Wait for readiness and connect to its events. */
async function startDev(t: TestContext, cwd: string, bin: string, flags: string[] = []) {
  const child = spawn(process.execPath, [bin, "dev", "--port", "0", "--json", ...flags], { cwd });
  const exited = once(child, "close");
  t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
  let stderr = "";
  const listeners = new Set<() => void>();
  child.stderr.on("data", chunk => {
    stderr += chunk;
    for (const listener of listeners) listener();
  });
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(lines, "line", { signal: t.signal }),
    exited.then(() => assert.fail(stderr)),
  ]);
  const { port, ...ready } = JSON.parse(line);
  assert.deepEqual(ready, { ok: true, ready: true });
  const events = devEvents(`ws://127.0.0.1:${port}/simwren-dev/events`);
  t.after(() => events.socket.terminate());
  /** Wait until stderr matches. Pipe data can arrive a little after the event that caused it. */
  async function waitForStderr(pattern: RegExp) {
    while (!pattern.test(stderr)) {
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          listeners.delete(wake);
          resolve();
        };
        listeners.add(wake);
        exited.then(() => reject(new Error(`dev exited before ${pattern}: ${stderr}`)));
      });
    }
    return stderr;
  }
  return {
    child,
    exited,
    port: port as number,
    until: (match: (status: Status) => boolean = () => true) => events.until<Status>("status", match),
    simulation: (match: (data: Status["simulation"]) => boolean) =>
      events.until<Status["simulation"]>("simulation", match),
    waitForStderr,
    stderr: () => stderr,
  };
}

test("dev reloads saved edits, reports a compile error by file and debugs the tick 12 regression", {
  timeout: 60000,
}, async t => {
  const { cwd, file, bin, run, write } = fixture(t);
  const baseline = readFileSync("test/fixtures/seed-dash.json", "utf8");
  const trace = file("baseline.json");
  write("game.ts", seedDash);
  write("simwren.ts", seedDashProject);
  write(
    "client.ts",
    `import { connect } from "simwren/client";
connect<unknown, unknown>(snapshot => { document.body.textContent = JSON.stringify(snapshot.state); }, () => {});`,
  );
  // The standalone project records the checkout baseline exactly.
  assert.equal(run(["playtest", "--record", trace]).result.ticks, 51);
  assert.deepEqual(JSON.parse(readFileSync(trace, "utf8")), JSON.parse(baseline));

  const { child, exited, port, until, simulation, waitForStderr } = await startDev(t, cwd, bin);
  const clients: WebSocket[] = [];
  const options = { signal: t.signal };
  try {
    const base = `http://127.0.0.1:${port}`;
    const dev = `${base}/simwren-dev/`;
    const first = await until();
    assert.deepEqual(first.build, { ok: true });
    assert.equal(first.attempt, 1);
    assert.equal(first.building, false);

    // The page loads the overlay after the game. Other routes keep their bytes.
    const page = await (await fetch(`${base}/`)).text();
    assert.equal(
      page,
      `${html}<script type="module" src="/simwren-dev/devtools/overlay.js" data-simwren-boot="${first.boot}" data-simwren-generation="1"></script>`,
    );
    for (const path of [
      "devtools/overlay.js",
      "devtools/debugger.js",
      "devtools/model.js",
      "testing/trace.js",
    ]) {
      const response = await fetch(dev + path);
      assert.equal(response.headers.get("content-type"), "text/javascript; charset=utf-8");
      assert.equal(
        await response.text(),
        readFileSync(file(`node_modules/simwren/dist/src/${path}`), "utf8"),
      );
    }
    const shell = await fetch(`${dev}debugger`);
    assert.match(shell.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    assert.match(await shell.text(), /src="\/simwren-dev\/devtools\/debugger\.js"/);

    // Simulation timing comes from the room on the server.
    const player = new WebSocket(`ws://127.0.0.1:${port}/play`);
    clients.push(player);
    await once(player, "message", options);
    const timed = await simulation(data => data.steps >= 3);
    assert(timed.meanMs >= 0 && timed.maxMs >= timed.meanMs);
    assert(timed.slowest.length > 0 && timed.slowest.length <= 5);
    assert(timed.intervalMs > 50, JSON.stringify(timed));

    // A compile error names the file and position. The previous room keeps running.
    const closed = once(player, "close", options);
    write("game.ts", `${seedDash}\nexport const broken: number = "seed";\n`);
    const errorLine = seedDash.split("\n").length + 1;
    const building = await until(data => data.building);
    assert.equal(building.attempt, 2);
    assert.deepEqual(building.changed, ["game.ts"]);
    const failed = await until(data => !data.building);
    assert.equal(failed.generation, 1);
    assert.equal(failed.attempt, 2);
    assert(!failed.build.ok);
    assert.deepEqual(
      { ...failed.build, message: failed.build.message?.slice(0, 7) },
      {
        ok: false,
        code: "build",
        reason: `TypeScript compilation failed in game.ts:${errorLine}:14.`,
        nextStep: "Fix the error and save. The last successful build keeps running.",
        file: "game.ts",
        line: errorLine,
        column: 14,
        message: "TS2322:",
      },
    );
    const stderr = await waitForStderr(new RegExp(`game\\.ts\\(${errorLine},14\\): error TS2322`));
    assert.doesNotMatch(stderr, /TSFILE|simwren\/dist\/src\/game\.d\.ts/);
    const status = await (await fetch(`${dev}status`)).json();
    assert.equal(status.generation, 1);
    assert.equal(status.build.file, "game.ts");
    assert.equal(player.readyState, WebSocket.OPEN);

    // The next successful build recovers without a restart and closes the old room for reload.
    write("game.ts", regression);
    const reloaded = await until(data => data.generation === 2);
    assert.deepEqual(reloaded.build, { ok: true });
    assert.equal(reloaded.building, false);
    assert.equal(reloaded.boot, first.boot);
    assert.equal((await closed)[0], 1012);
    await waitForStderr(/Reloaded build 2\./);
    assert.match(await (await fetch(`${base}/`)).text(), /data-simwren-generation="2"/);
    const second = new WebSocket(`ws://127.0.0.1:${port}/play`);
    clients.push(second);
    const [raw] = await once(second, "message", options);
    assert.equal(JSON.parse(raw.toString()).slot, 0);

    // The debugger reports the same divergence and tick as the CLI in the same directory.
    const json = { "Content-Type": "application/json" };
    const opened = await (
      await fetch(`${dev}trace`, { method: "POST", headers: json, body: baseline })
    ).json();
    assert.deepEqual(opened, {
      ok: true,
      trace: opened.trace,
      gameId: "seed-dash",
      rulesRevision: "1",
      ticks: 51,
    });
    const body = JSON.stringify({ trace: opened.trace });
    const { ran, ...replayed } = await (
      await fetch(`${dev}replay`, { method: "POST", headers: json, body })
    ).json();
    assert.deepEqual(ran, { generation: 2, buildOk: true });
    const cli = run(["replay", trace], 1).result;
    assert.deepEqual(replayed, cli);
    assert.equal(replayed.code, "divergence");
    assert.equal(replayed.tick, 12);
    assert.equal(replayed.path, "$.birds[0].score");
    assert.equal(replayed.expected, 1);
    assert.equal(replayed.actual, 2);
    const { changes, ...inspected } = await (await fetch(`${dev}tick?trace=${opened.trace}&n=12`)).json();
    assert.deepEqual(inspected, run(["inspect", trace, "--tick", "12"]).result);
    assert.deepEqual(changes, ["$.birds[0].y", "$.birds[1].y", "$.tick"]);
    const start = await (await fetch(`${dev}tick?trace=${opened.trace}&n=0`)).json();
    assert.deepEqual(start.changes, []);
    assert.equal(start.inputs, null);

    // A project that fails to import keeps the last room. stderr names the error, the page does not.
    write("simwren.ts", `throw new Error("private detail");\n${seedDashProject}`);
    const broken = await until(data => !data.building && !data.build.ok);
    assert.equal(broken.build.code, "game");
    assert.equal(broken.generation, 2);
    assert.doesNotMatch(JSON.stringify(broken), /private detail/);
    assert.match(broken.build.nextStep ?? "", /last successful build keeps running/);
    await waitForStderr(/Error: private detail\nat \.\/simwren\.ts:1:7/);
    // The replay uses the last successful build and says so.
    const during = await (await fetch(`${dev}replay`, { method: "POST", headers: json, body })).json();
    assert.deepEqual(during.ran, { generation: 2, buildOk: false });
    write("simwren.ts", seedDashProject.replace('rulesRevision: "1"', 'rulesRevision: "2"'));
    await until(data => data.generation === 3);
    const fixed = await (await fetch(`${dev}replay`, { method: "POST", headers: json, body })).json();
    assert.equal(fixed.rulesRevision, "2");
    assert.equal(fixed.tick, 12);

    const stopped = clients
      .filter(peer => peer.readyState === WebSocket.OPEN)
      .map(peer => once(peer, "close"));
    child.kill("SIGTERM");
    for (const [code] of await Promise.all(stopped)) assert.equal(code, 1001);
    assert.deepEqual(await exited, [0, null]);
  } finally {
    for (const peer of clients) peer.terminate();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
  }
});

test("dev rebuilds for build inputs only, including nested helpers, renames and new directories", {
  timeout: 60000,
}, async t => {
  const { cwd, bin, write, file, run } = fixture(t);
  // The rules revision reads a nested helper and a level module in their own directories.
  mkdirSync(file("rules"));
  mkdirSync(file("levels"));
  write("rules/bonus.ts", "export const bonus = 0;\n");
  write("levels/one.ts", 'export const level = "one";\n');
  write(
    "simwren.ts",
    entry
      .replace(
        'import { game } from "./game.ts";',
        'import { game } from "./game.ts";\nimport { bonus } from "./rules/bonus.ts";\nimport { level } from "./levels/one.ts";',
      )
      .replace('rulesRevision: "1"', 'rulesRevision: "1-" + bonus + "-" + level'),
  );
  const { child, exited, port, until } = await startDev(t, cwd, bin);
  try {
    const dev = `http://127.0.0.1:${port}/simwren-dev/`;
    const json = { "Content-Type": "application/json" };
    assert.equal((await until()).generation, 1);
    // Record a match while dev runs, as the starter README suggests. The recording does not rebuild.
    run(["playtest", "--record", "match.json"]);
    const opened = await fetch(`${dev}trace`, {
      method: "POST",
      headers: json,
      body: readFileSync(file("match.json"), "utf8"),
    });
    const body = JSON.stringify({ trace: (await opened.json()).trace });
    const rules = async () =>
      (await (await fetch(`${dev}replay`, { method: "POST", headers: json, body })).json()).rulesRevision;
    assert.equal(await rules(), "1-0-one");

    // Editor files, dependencies, output and docs do not rebuild. A real edit after them is the barrier.
    mkdirSync(file("node_modules/x"), { recursive: true });
    write("node_modules/x/x.js", "x");
    write("game.ts.swp", "x");
    write("README.md", "# Edited");
    mkdirSync(file("dist"), { recursive: true });
    write("dist/x.js", "x");
    write("rules/bonus.ts", "export const bonus = 1;\n");
    const nested = await until(data => data.generation === 2);
    assert.deepEqual(nested.changed, ["rules/bonus.ts"]);
    assert.equal(nested.attempt, 2);
    assert.equal(await rules(), "1-1-one");

    // A rename save replaces the file in one step.
    write("rules/bonus.ts.tmp", "export const bonus = 2;\n");
    renameSync(file("rules/bonus.ts.tmp"), file("rules/bonus.ts"));
    const renamed = await until(data => data.generation === 3);
    assert(renamed.changed.includes("rules/bonus.ts"), renamed.changed.join());
    assert.equal(await rules(), "1-2-one");

    // rm -rf levels && mkdir levels: later edits in the new directory still reload.
    rmSync(file("levels"), { recursive: true });
    mkdirSync(file("levels"));
    write("levels/one.ts", 'export const level = "two";\n');
    await until(data => !data.building && data.build.ok && data.generation > 3);
    assert.equal(await rules(), "1-2-two");
    const generation = (await (await fetch(`${dev}status`)).json()).generation;
    write("levels/one.ts", 'export const level = "three";\n');
    const edited = await until(data => !data.building && data.generation > generation);
    assert(edited.changed.includes("levels/one.ts"), edited.changed.join());
    assert.equal(await rules(), "1-2-three");
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
});

test("dev rejects cross-origin and invalid debugger requests", { timeout: 30000 }, async t => {
  const { cwd, bin } = fixture(t);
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
  const { cwd, bin, run } = fixture(t);
  assert.equal(run(["dev", "--no-watch=1"], 2).result.code, "usage");
  const { child, exited, port, until } = await startDev(t, cwd, bin, ["--no-overlay", "--no-watch"]);
  try {
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), html);
    const status = await until();
    assert.equal(status.watching, false);
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
});

test("a compiler spawn failure without pipes returns a build failure", t => {
  const { cwd } = fixture(t);
  // Isolate the built-in module override from other builds. EMFILE can leave both pipes absent.
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import childProcess from "node:child_process";
    import { EventEmitter } from "node:events";
    import { syncBuiltinESMExports } from "node:module";
    import { buildProject } from "./node_modules/simwren/dist/src/dev.js";
    childProcess.spawn = () => {
      const child = new EventEmitter();
      process.nextTick(() => child.emit("error", new Error("EMFILE")));
      return child;
    };
    syncBuiltinESMExports();
    const result = await buildProject();
    assert.equal(result.ok, false);
    assert.equal(result.code, "build");
  `,
    ],
    { cwd, encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 0, result.stderr);
});
