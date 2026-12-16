import { roomCli } from "./room-cli.ts";
import { writeMedia } from "../examples/assets/media.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { setTimeout } from "node:timers/promises";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { acceptsHost } from "../src/server.ts";
import { startDevHost } from "../src/dev.ts";
import { defineProject } from "../src/project.ts";

const config = {
  compilerOptions: {
    target: "ES2023",
    module: "NodeNext",
    types: ["node"],
    strict: true,
    rewriteRelativeImportExtensions: true,
    outDir: "dist",
  },
};
const html = `<script type="importmap">{"imports":{"simwren/client":"/simwren-client.js"}}</script>
<script type="module" src="/client.js"></script>`;
const client = `import { connect } from "simwren/client";
connect<string, number>(snapshot => document.body.textContent = snapshot.state, () => {});`;
const game = readFileSync("test/consumer/game.ts", "utf8");
const entry = 'console.log("project loaded");\n' + readFileSync("test/consumer/simwren.ts", "utf8");

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "simwren dev "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = (name: string) => join(cwd, name);
  const write = (name: string, text: string) => writeFileSync(file(name), text);

  // Install only files from the package allowlist, with offline links to npm ci dependencies.
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const sdk = file("node_modules/simwren");
  for (const path of ["package.json", ...manifest.files]) cpSync(path, join(sdk, path), { recursive: true });
  mkdirSync(file("node_modules/@types"));
  for (const name of ["typescript", ...Object.keys(manifest.dependencies)]) {
    symlinkSync(resolve("node_modules", name), file("node_modules/" + name), "junction");
  }
  const bin = join(sdk, manifest.bin.simwren);
  write("package.json", '{"type":"module","private":true}');
  write("tsconfig.json", JSON.stringify(config));
  write("simwren.ts", entry);
  write("game.ts", game);
  write("client.ts", client);
  write("index.html", html);

  function run(args: string[], status = 0) {
    const child = spawnSync(process.execPath, [bin, ...args, "--json"], {
      cwd,
      encoding: "utf8",
      timeout: 15000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, status, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.ok, status === 0);
    if (status) assert(result.nextStep && child.stderr.includes(result.nextStep));
    return { result, stderr: child.stderr };
  }
  return { cwd, file, write, bin, run };
}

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
    for (const [path, type, body] of [
      ["/", "text/html", html],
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
