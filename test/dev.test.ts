import { roomCli } from "./room-cli.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { entry, fixture } from "./project-fixture.ts";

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

test("screenshot reads a recorded tick and slot before it needs a browser", t => {
  const { cwd, run, write } = fixture(t);
  // The browser step must fail, so any other code comes from an earlier check.
  write("node_modules/playwright-core.js", "throw Error('unavailable');");
  run(["playtest", "--record", "match.json"]);
  const trace = JSON.parse(readFileSync(join(cwd, "match.json"), "utf8"));
  const last = trace.steps.length;
  const recorded = (...args: string[]) => ["screenshot", "view.png", "--trace", "match.json", ...args];
  for (const args of [
    ["screenshot", "view.png", "--tick", "1"],
    ["screenshot", "view.png", "--slot", "0"],
    recorded("--tick", "1.5"),
    recorded("--slot=-1"),
    recorded("--tick", String(last + 1)),
  ]) {
    const { result, stderr } = run(args, 2);
    assert.equal(result.code, "usage", args.join(" "));
    assert.doesNotMatch(stderr, /project loaded/);
  }
  const slot = run(recorded("--slot", "2"), 2).result;
  assert.equal(slot.code, "usage");
  assert.match(slot.nextStep, /0 to 1/);
  for (const args of [recorded(), recorded("--tick", "0", "--slot", "1"), recorded("--tick", String(last))]) {
    assert.equal(run(args, 1).result.code, "browser", args.join(" "));
  }

  write("other.json", JSON.stringify({ ...trace, gameId: "other" }));
  assert.equal(run(["screenshot", "view.png", "--trace", "other.json"], 1).result.code, "unknown-game");
  write("broken.json", "{");
  assert.equal(run(["screenshot", "view.png", "--trace", "broken.json"], 1).result.code, "json");
  assert.equal(run(["screenshot", "view.png", "--trace", "absent.json"], 1).result.code, "read");
  write(
    "simwren.ts",
    entry.replace("export default", "const project =") +
      "\nexport default {...project, snapshot: undefined};",
  );
  assert.equal(run(recorded(), 1).result.code, "config");
  // A bad adapter must not fall back to the live first player.
  for (const snapshot of [
    "() => undefined",
    "(state: any, _slot: any, tick: any) => project.snapshot(state, 0, tick)",
    "(state: any, slot: any) => project.snapshot(state, slot)",
  ]) {
    write(
      "simwren.ts",
      entry.replace("export default", "const project: any =") +
        `\nexport default {...project, snapshot: ${snapshot}};`,
    );
    const { result } = run(recorded("--slot", "1"), 1);
    assert.equal(result.code, "config", snapshot);
    assert.match(result.reason, /no snapshot/);
  }

  // The recorded view needs no room, so broken rules cannot stop it. The missing browser does.
  write(
    "simwren.ts",
    entry.replace("export default", "const project =") +
      "\nexport default {...project, createHost() { throw Error('room started'); }};",
  );
  assert.equal(run(recorded(), 1).result.code, "browser");
});

test("the screenshot host stays alive after a refusal, so its exit cannot hide the reason", t => {
  const { cwd, bin, write } = fixture(t);
  const host = pathToFileURL(join(dirname(realpathSync(bin)), "screenshot-host.js")).href;
  write(
    "refusal.mjs",
    `import { once } from "node:events";
    import { Worker } from "node:worker_threads";
    const worker = new Worker(new URL(${JSON.stringify(host)}), {
      stdout: true,
      workerData: { view: { gameId: "other", state: {}, tick: 0, slot: 0 }, modules: new Map() },
    });
    const exit = once(worker, "exit").then(() => "exited");
    const [message] = await once(worker, "message");
    const alive = new Promise(resolve => setTimeout(resolve, 500, "alive"));
    console.log(JSON.stringify({ code: message.code, worker: await Promise.race([exit, alive]) }));
    await worker.terminate();`,
  );
  const child = spawnSync(process.execPath, ["refusal.mjs"], { cwd, encoding: "utf8", timeout: 15000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), { code: "unknown-game", worker: "alive" });
});

test("screenshot reports a project import that never finishes", t => {
  const { run, write } = fixture(t);
  write("simwren.ts", `${entry}\nawait new Promise(() => {});`);
  const { code, reason } = run(["screenshot", "view.png"], 1).result;
  assert.deepEqual([code, reason], ["game", "The project import never finished."]);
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

test("checkout rooms serves the first two examples with the same private admission and shutdown", {
  timeout: 60_000,
}, async t => {
  for (const game of ["seed-dash", "tide-call"]) {
    await roomCli(t, process.cwd(), "examples/cli.ts", game);
  }
  const command = spawnSync(process.execPath, ["examples/cli.ts", "rooms", "--game", "other", "--json"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(command.status, 2);
  assert.equal(JSON.parse(command.stdout).code, "usage");
});

test("checkout rooms serves the other two-player games", { timeout: 60000 }, async t => {
  for (const game of [
    "thornwall",
    "burrow",
    "burrowbound",
    "castle-crash",
    "echo-valley",
    "wildwood",
    "harbour-run",
    "lantern-yard",
  ])
    await roomCli(t, process.cwd(), "examples/cli.ts", game);
});
