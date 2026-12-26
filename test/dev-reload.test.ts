import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { WebSocket } from "ws";

import { fixture, html, installedCommands } from "./project-fixture.ts";
import { startDev } from "./dev-process.ts";
import { earlyScripts } from "../src/dev.ts";

// Seed Dash as a standalone project records the same trace as the checkout fixture.
const seedDash = readFileSync("examples/seed-dash/game.ts", "utf8")
  .replace("../../src/game.ts", "simwren")
  .replace("../../src/input.ts", "simwren/input");
const seedDashProject = `import { defineProject } from "simwren/project";
import { game } from "./game.ts";
export default defineProject(game, {
  gameId: "seed-dash",
  rulesRevision: "1",
  bots: [state => state.seed, (state, tick) => (tick % 3 === 1 ? state.seed : null)],
  start: seed => ({ ...game.initial(), tick: seed }),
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

test("dev reloads saved edits, reports a compile error by file and debugs the tick 12 regression", {
  timeout: 60000,
}, async t => {
  const { cwd, file, bin, write } = fixture(t);
  const call = await installedCommands({ cwd, file });
  const baseline = readFileSync("test/fixtures/seed-dash.json", "utf8");
  const trace = file("baseline.json");
  write("game.ts", seedDash);
  write("simwren.ts", seedDashProject);
  const client = `import { connect } from "simwren/client";
connect<unknown, unknown>(snapshot => { document.body.textContent = JSON.stringify(snapshot.state); }, () => {});`;
  write("client.ts", client);
  writeFileSync(trace, baseline);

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
      `${earlyScripts}${html}<script type="module" src="/simwren-dev/devtools/overlay.js" data-simwren-boot="${first.boot}" data-simwren-generation="1"></script>`,
    );
    for (const path of [
      "devtools/overlay.js",
      "devtools/debugger.js",
      "devtools/model.js",
      "devtools/seats.js",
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

    assert.match(await (await fetch(`${dev}seats`)).text(), /src="\/simwren-dev\/devtools\/seats\.js"/);
    assert.equal(first.slots, 2);
    await waitForStderr(new RegExp(`Every seat on one page: ${dev}seats\n`));
    const json = { "Content-Type": "application/json" };
    const seeded = JSON.parse(baseline);
    seeded.projectSeed = 3;
    seeded.initialState.tick = 3;
    seeded.steps = [];
    const seededBody = JSON.stringify(seeded);
    const seededFile = file("seeded.json");
    writeFileSync(seededFile, seededBody);
    const uploaded = await (
      await fetch(`${dev}trace`, { method: "POST", headers: json, body: seededBody })
    ).json();
    const { ran: seededBuild, ...seededReplay } = await (
      await fetch(`${dev}replay`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ trace: uploaded.trace }),
      })
    ).json();
    assert.equal(seededBuild.generation, 1);
    assert.deepEqual(seededReplay, (await call(t, "replay", {}, seededFile)).result);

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
    const replayTrace = async () =>
      (await fetch(`${dev}replay`, { method: "POST", headers: json, body })).json();
    // The standalone project repeats the checkout baseline exactly.
    assert.deepEqual(await replayTrace(), {
      ok: true,
      ticks: 51,
      recordedRulesRevision: "1",
      rulesRevision: "1",
      ran: { boot: first.boot, generation: 1, buildOk: true },
    });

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
    const { ran, ...replayed } = await replayTrace();
    assert.deepEqual(ran, { boot: first.boot, generation: 2, buildOk: true });
    const cli = (await call(t, "replay", {}, trace)).result;
    assert.deepEqual(replayed, cli);
    assert.equal(replayed.code, "divergence");
    assert.equal(replayed.tick, 12);
    assert.equal(replayed.path, "$.birds[0].score");
    assert.equal(replayed.expected, 1);
    assert.equal(replayed.actual, 2);
    const { changes, ...inspected } = await (await fetch(`${dev}tick?trace=${opened.trace}&n=12`)).json();
    assert.deepEqual(inspected, (await call(t, "inspect", { tick: "12" }, trace)).result);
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
    const during = await replayTrace();
    assert.deepEqual(during.ran, { boot: first.boot, generation: 2, buildOk: false });
    write("simwren.ts", seedDashProject.replace('rulesRevision: "1"', 'rulesRevision: "2"'));
    // A reload also names an import that the page cannot load.
    write("client.ts", `${client}\nexport { createRandom } from "simwren/random";\n`);
    await waitForStderr(/Reloaded build 3\.\nWarning: The page cannot load "simwren\/random"/);
    const fixed = await replayTrace();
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
