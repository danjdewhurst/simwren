import { roomCli } from "./room-cli.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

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
