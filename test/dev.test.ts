import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { get } from "node:http";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import test, { after, beforeEach, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { chooseAddress } from "../src/cli/network.ts";
import { roomsCommand } from "../src/cli/project.ts";
import type { RecordedView } from "../src/cli/screenshot-host.ts";
import { commandHere, entry, installedCommands, linkedFixture as fixture, trace } from "./project-fixture.ts";
import { roomCli } from "./room-cli.ts";
import { peer } from "./room-peer.ts";

// These cases change only simwren.ts, so they share one project and need no TypeScript.
const { cwd, file, run, write, reset, stubCompiler } = fixture({ after });
stubCompiler();
write("match.json", trace);
// The browser step must fail, so any other code comes from an earlier check. A global Playwright cannot help.
write("node_modules/playwright-core.js", "throw Error('unavailable');");
beforeEach(reset);
const call = await installedCommands({ cwd, file });

test("the installed help lists the options of screenshot and rooms", () => {
  assert.match(run(["--help"]).result.help, /rooms .*--port[\s\S]*screenshot FILE\.png .*--width/);
});

test("screenshot checks the request before it builds the game", async t => {
  // Without this file, any build fails.
  rmSync(file("index.html"));
  for (const [name, options = {}] of [
    ["bad.jpg"],
    ["ok.png", { width: "239" }],
    ["ok.png", { height: "2561" }],
    ["ok.png", { width: "2e3" }],
    ["ok.png", { tick: "1" }],
    ["ok.png", { slot: "0" }],
    ["ok.png", { trace: "match.json", tick: "1.5" }],
    ["ok.png", { trace: "match.json", slot: "-1" }],
    ["ok.png", { trace: "match.json", tick: "2" }],
  ] as [string, Record<string, string>?][]) {
    const { result } = await call(t, "screenshot", options, name);
    assert.equal(result.code, "usage", JSON.stringify([name, options]));
  }
  write("broken.json", "{");
  for (const [name, code] of [
    ["broken.json", "json"],
    ["absent.json", "read"],
    ["match.json", "build"],
  ] as const)
    assert.equal((await call(t, "screenshot", { trace: name }, "view.png")).result.code, code);
});

test("screenshot refuses an unknown seat and explains missing browser tools", async t => {
  const recorded = (options: Record<string, string>) =>
    call(t, "screenshot", { trace: "match.json", ...options }, "view.png");
  const slot = (await recorded({ slot: "2" })).result;
  assert(!slot.ok);
  assert.equal(slot.code, "usage");
  assert.match(slot.nextStep, /0 to 1/);
  // The recorded view needs no room, so broken rules cannot stop it. The missing browser does.
  write(
    "simwren.ts",
    entry.replace("export default", "const project =") +
      "\nexport default {...project, createHost() { throw Error('room started'); }};",
  );
  const { result } = await recorded({ tick: "0", slot: "1" });
  assert(!result.ok);
  assert.equal(result.code, "browser");
  assert.match(result.nextStep, /CHROME_PATH/);
});

/** Start the installed screenshot host with a recorded view and return its answer. */
async function hostAnswer(t: TestContext, view: Partial<RecordedView> = {}) {
  const home = process.cwd();
  const url = pathToFileURL(file("node_modules/simwren/dist/src/cli/screenshot-host.js"));
  process.chdir(cwd);
  try {
    const worker = new Worker(url, {
      stdout: true,
      workerData: {
        view: { gameId: "consumer", state: { hidden: 1 }, tick: 1, slot: 1, ...view },
        modules: new Map(),
      },
    });
    t.after(() => worker.terminate());
    const [answer] = await once(worker, "message");
    return { worker, answer };
  } finally {
    process.chdir(home);
  }
}

test("a recorded view draws the requested tick and slot", async t => {
  const { answer } = await hostAnswer(t);
  assert.equal(answer.ok, true);
  assert.deepEqual(JSON.parse(answer.frame), {
    slot: 1,
    connected: [true, true],
    state: "1",
    tick: 1,
    ack: 0,
  });
});

test("the screenshot host stays alive after a refusal, so its exit cannot hide the reason", async t => {
  const { worker, answer } = await hostAnswer(t, { gameId: "other" });
  assert.equal(answer.code, "unknown-game");
  const exit = once(worker, "exit").then(() => "exited");
  assert.equal(await Promise.race([exit, setTimeout(500, "alive")]), "alive");
});

test("screenshot reports a project import that never finishes", async t => {
  write("simwren.ts", `${entry}\nawait new Promise(() => {});`);
  const { code, reason } = (await hostAnswer(t)).answer;
  assert.deepEqual([code, reason], ["game", "The project import never finished."]);
});

test("a recorded view never falls back to the live first player", async t => {
  for (const [snapshot, reason] of [
    ["undefined", /does not support/],
    ["() => undefined", /no snapshot/],
    ["(state: any, _slot: any, tick: any) => project.snapshot(state, 0, tick)", /no snapshot/],
    ["(state: any, slot: any) => project.snapshot(state, slot)", /no snapshot/],
  ] as const) {
    write(
      "simwren.ts",
      entry.replace("export default", "const project: any =") +
        `\nexport default {...project, snapshot: ${snapshot}};`,
    );
    const { answer } = await hostAnswer(t);
    assert.equal(answer.code, "config", snapshot);
    assert.match(answer.reason, reason);
  }
});

test("rooms refuses an invalid port and a project without a private host", async t => {
  assert.equal((await call(t, "rooms", { port: "65536" })).result.code, "usage");
  write(
    "simwren.ts",
    entry.replace("export default", "const project =") +
      "\nexport default {...project, createRoomHost: undefined};",
  );
  assert.equal((await call(t, "rooms", { port: "0" })).result.code, "project");
});

test("the installed rooms command builds the game and serves only the private client files", {
  timeout: 30000,
}, async t => {
  const { cwd, bin } = fixture(t);
  await roomCli(t, cwd, bin);
});

test("rooms --address serves only the selected address", {
  // Only Linux owns the whole loopback range without extra setup.
  skip: process.platform !== "linux",
  timeout: 60_000,
}, async t => {
  const { cwd, bin, stubCompiler } = fixture(t);
  stubCompiler();
  // The example host already has the loopback mark when the command adds the address.
  for (const [directory, args] of [
    [cwd, [bin, "rooms"]],
    [process.cwd(), ["examples/cli.ts", "rooms", "--game", "castle-crash"]],
  ] as const) {
    const child = spawn(process.execPath, [...args, "--address", "127.0.0.2", "--port", "0", "--json"], {
      cwd: directory,
    });
    const exited = once(child, "close");
    t.after(() => child.kill("SIGKILL"));
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
    const [line] = await Promise.race([
      once(createInterface({ input: child.stdout }), "line", { signal: t.signal }),
      exited.then(() => assert.fail(stderr)),
    ]);
    const { port, url } = JSON.parse(line);
    assert.equal(url, `http://127.0.0.2:${port}/`);
    async function status(headers: Record<string, string> = {}) {
      const [response] = await once(get(url, { headers, signal: t.signal }), "response");
      response.resume();
      return response.statusCode;
    }
    assert.equal(await status(), 200);
    for (const name of [`127.0.0.1:${port}`, `localhost:${port}`, "127.0.0.2", `127.0.0.2:${port + 1}`])
      assert.equal(await status({ Host: name }), 403, name);
    await assert.rejects(once(connect(port, "127.0.0.1"), "connect"), { code: "ECONNREFUSED" });
    const play = `ws://127.0.0.2:${port}/play`;
    const wrong = { origin: `http://127.0.0.1:${port}` };
    assert.equal(await peer(play, { type: "create" }, wrong).closed, 1008);
    const options = { origin: url.slice(0, -1) };
    const creator = peer(play, { type: "create" }, options);
    await creator.until(f => f.phase === "waiting", 30_000);
    assert(creator.seat.invite);
    const guest = peer(play, { type: "join", invite: creator.seat.invite }, options);
    await guest.until(f => f.phase === "playing", 30_000);
    child.kill("SIGTERM");
    assert.deepEqual(await exited, [0, null]);
    assert(stderr.includes(`Open ${url} on each device.`), stderr);
    assert.match(stderr, /Warning: Anyone who can reach this address .* not encrypted\./);
    // The QR code is for a terminal only.
    assert(!stderr.includes("\x1b"));
  }
});

test("rooms refuses an address that it cannot select before it builds the game", {
  timeout: 60_000,
}, async () => {
  // This directory is no project, so any build fails.
  assert.match((await commandHere(["rooms", "--help"])).help, /--address IP\|lan/);
  for (const address of ["0.0.0.0", "192.0.2.1", "::1", "localhost", "127.1"]) {
    const { code, reason } = await commandHere(["rooms", "--address", address], 2);
    assert.deepEqual([code, reason], ["usage", "--address is not an IPv4 address of this computer."]);
  }
  await commandHere(["rooms", "--address"], 2);
  // The debugger stays on loopback.
  await commandHere(["dev", "--address", "127.0.0.1"], 2);
});

test("lan selects the only private address and never guesses", () => {
  const entry = (address: string, prefix: number, internal = false) => ({
    address,
    netmask: "",
    family: "IPv4" as const,
    mac: "",
    internal,
    cidr: `${address}/${prefix}`,
  });
  const v6 = { ...entry("fd00::1", 64), family: "IPv6" as const, scopeid: 0 };
  const lo = [entry("127.0.0.1", 8, true)];
  const vpn = [entry("100.101.2.3", 32)];
  const wifi = [v6, entry("192.168.1.20", 24)];
  const docker = [entry("172.17.0.1", 16)];
  const failed = (value: string, interfaces: Parameters<typeof chooseAddress>[1]) => {
    const result = chooseAddress(value, interfaces);
    assert(!result.ok);
    assert.equal(result.code, "usage");
    return result;
  };
  assert.deepEqual(chooseAddress("lan", { lo, vpn, wifi }), { ok: true, address: "192.168.1.20" });
  const two = failed("lan", { lo, vpn, wifi, docker });
  assert.match(two.reason, /more than one private/);
  assert.match(two.nextStep, /: 192\.168\.1\.20 \(wifi\), 172\.17\.0\.1 \(docker\)\.$/);
  const none = failed("lan", { lo, vpn, public: [entry("172.32.0.1", 16)] });
  assert.match(none.reason, /no private/);
  assert.match(none.nextStep, /100\.101\.2\.3 \(vpn\), 172\.32\.0\.1 \(public\)/);
  assert.match(failed("lan", { lo }).nextStep, /Connect this computer/);
  // Another address in a network of this computer belongs to another device.
  for (const value of ["192.168.1.21", "0.0.0.0", "fd00::1", "wifi"]) failed(value, { lo, wifi });
  for (const value of ["100.101.2.3", "172.17.0.1", "127.0.0.1", "127.0.0.2"])
    assert.deepEqual(chooseAddress(value, { lo, vpn, docker }), { ok: true, address: value });
});

test("checkout rooms serves the first two examples with the same private admission and shutdown", {
  timeout: 60_000,
}, async t => {
  for (const game of ["seed-dash", "tide-call"]) {
    await roomCli(t, process.cwd(), "examples/cli.ts", game);
  }
});

test("only the checkout rooms command accepts a game, and only one that it has", async () => {
  assert.deepEqual(roomsCommand().options, ["port", "address"]);
  const examples = roomsCommand({ "seed-dash": () => assert.fail("The host must not start.") });
  const result = await examples.run({ argument: "", options: new Map([["game", "other"]]) });
  assert.equal(result.code, "usage");
});

test("checkout rooms serves the other two-player games", { timeout: 60000 }, async t => {
  const games = [
    "thornwall",
    "burrow",
    "burrowbound",
    "castle-crash",
    "echo-valley",
    "wildwood",
    "harbour-run",
    "lantern-leap",
    "lantern-yard",
  ].values();
  // Three workers share the list.
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (const game of games) await roomCli(t, process.cwd(), "examples/cli.ts", game);
    }),
  );
});
