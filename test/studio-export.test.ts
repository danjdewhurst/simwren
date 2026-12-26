import { defaultTree } from "../examples/studio/behaviour-panel.ts";
import { on } from "node:events";
import { WebSocket } from "ws";
import type { Snapshot } from "../src/game.ts";
import type { State } from "../examples/studio/game.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { puzzle } from "../examples/studio/two-switch.ts";
import { parseProject } from "../src/project3d.ts";
import { withGame } from "./studio-export.ts";

test("Studio exports only the start scene and a self-contained player", async t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-export-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "project.json");
  const target = join(dir, "game.tar");
  const run = () =>
    spawnSync(process.execPath, ["dist/examples/studio/export.js", source, target], { encoding: "utf8" });
  writeFileSync(source, JSON.stringify({ ...puzzle, assets: [] }));
  const invalid = run();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Unknown asset at .*objects\[0\].*model references/);
  const project = parseProject(puzzle);
  const first = project.levels[0];
  assert(first);
  first.appearance = { sun: "east", shadows: "low", fog: "mist", particles: "snow", reduced: false };
  first.environment = {
    ticksPerDay: 20,
    daysPerSeason: 2,
    weatherTicks: 5,
    seed: 42,
    westWind: 3,
    eastWind: -4,
  };
  const tree = defaultTree();
  tree.sight = 0;
  tree.hearing = 25;
  tree.branches = [{ sense: "hearing", attitude: "any", action: "wait", change: 1 }];
  first.npc = { x: 5, z: 12, behaviour: "tree", tree, waypoints: [{ x: 18, z: 12 }] };
  first.objects.push({ asset: "crate", x: 12, z: 10, role: "dynamic", mass: 2, friction: 0, impulseX: 2 });
  project.levels.unshift({ ...first, id: "private", name: "unpublished-tab" });
  const model = puzzle.assets[0];
  assert(model);
  project.assets.push({ ...model, id: "unused-model", vertices: [0, 0, 0, 0.5, 0, 0, 0, 1, 0.5] });
  writeFileSync(source, JSON.stringify({ ...project, draft: "private-draft" }));
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const repeat = run();
  assert.equal(repeat.status, 1);
  assert.match(repeat.stderr, /Cannot export game\. .*EEXIST.*model references/);
  assert.doesNotMatch(
    readFileSync(target, "utf8"),
    /private-draft|unused-model|unpublished-tab|studio\/(client|editor|workspace|drafts|model-usage)\.js/,
  );
  await withGame(target, async (url, cwd) => {
    const editorModules = [
      "terrain.js",
      "editor-ui.js",
      "editor-session.js",
      "object-inspector.js",
      "play-session.js",
    ];
    for (const path of [
      "examples/studio/model-usage.js",
      "src/plugins.js",
      ...editorModules.map(name => "examples/studio/" + name),
    ])
      assert.equal(existsSync(join(cwd, path)), false);
    for (const path of ["LICENSE", "three-LICENSE", "node_modules/ws/LICENSE"])
      assert.match(readFileSync(join(cwd, path), "utf8"), /Copyright/i);
    assert.match(readFileSync(join(cwd, "README.md"), "utf8"), /node start.mjs/);
    const manifest = readFileSync(join(cwd, ".dockerignore"), "utf8").split("\n");
    assert.equal(manifest[0], "**");
    for (const file of [
      "level.json",
      "examples/studio/private.js",
      "deploy/control.js",
      "src/client/lobby.js",
      "simwren.svg",
    ]) {
      assert(manifest.includes("!" + file));
      assert(readFileSync(join(cwd, file)).length);
    }
    assert.match(readFileSync(join(cwd, "Dockerfile"), "utf8"), /org.simwren.private-host="project-v1"/);
    const html = await (await fetch(url)).text();
    assert.match(html, /player\.js/);
    assert.doesNotMatch(html, /Playtest|Export|editor/i);
    for (const path of [
      "project.json",
      "editor.js",
      "model-usage.js",
      "src/plugins.js",
      "drafts.js",
      "workspace.js",
      ...editorModules,
      "game.js",
      "src/server.js",
      "start.mjs",
      "Dockerfile",
      "deploy/control.js",
      "src/client/rooms.js",
      "runtime.tar",
      "simwren-dev/",
      "simwren-dev/overlay.js",
    ])
      assert.equal((await fetch(url + "/" + path)).status, 404, path);
    const level = await (await fetch(url + "/level.json")).json();
    assert.deepEqual(level.environment, first.environment);
    assert.deepEqual(level.npc, first.npc);
    assert.deepEqual(level.rules, first.rules);
    assert.deepEqual(level.appearance, first.appearance);
    // Follow each import from the player, so no module can be missing.
    const seen = new Set<string>();
    const open = ["/player.js"];
    for (let file = open.pop(); file; file = open.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const response = await fetch(url + file);
      assert.equal(response.status, 200, file);
      for (const [, path = ""] of (await response.text()).matchAll(/(?:from|import) ?"(\.[^"]+)"/g))
        open.push(new URL(path, url + file).pathname);
    }
    for (const path of ["/appearance.js", "/display.js", "/src/environment.js", "/src/predict.js"])
      assert(seen.has(path), path);
    assert.deepEqual(
      level.assets,
      project.assets.filter(a => a.id === "crate"),
    );
    const socket = new WebSocket(url.replace("http:", "ws:") + "/play");
    try {
      const signal = AbortSignal.timeout(5000);
      const messages = on(socket, "message", { signal });
      async function read(): Promise<Snapshot<State>> {
        const { value } = await messages.next();
        assert(value);
        return JSON.parse(value[0].toString());
      }
      await read();
      socket.send(JSON.stringify({ x: 1, z: 0, won: true }));
      let frame = await read();
      while (frame.ack !== 1) frame = await read();
      const { state } = frame;
      assert.equal(state.environment?.tick, frame.tick);
      assert((state.npc?.x ?? 0) > 5);
      assert.equal(state.npc?.decision?.branch, "fallback");
      assert.equal(state.won, false);
      assert.equal(state.objects.at(-1)?.vx, 1);
      assert.equal(state.players[0]?.x, 2);
      socket.send(JSON.stringify({ x: 1, z: 0 }));
      do frame = await read();
      while (frame.ack !== 2);
      assert.equal(frame.state.players[0]?.x, 2.25);
      assert.equal(frame.state.npc?.decision?.branch, 1);
      assert.equal(frame.state.npc?.decision?.target, 0);
      assert.deepEqual(frame.state.npc?.decision?.relationships, [-1, 2]);
    } finally {
      socket.terminate();
    }
    const start = (port: string) =>
      spawnSync(process.execPath, ["start.mjs"], {
        cwd,
        encoding: "utf8",
        timeout: 30_000,
        env: { PORT: port },
      });
    for (const port of ["abc", "65536", new URL(url).port]) {
      const failed = start(port);
      assert.equal(failed.status, 1, failed.stderr);
      assert.match(failed.stderr, /Set PORT/);
    }
    const path = join(cwd, "level.json");
    const original = readFileSync(path);
    writeFileSync(path, Buffer.from([0xff]));
    assert.match(start("0").stderr, /UTF-8/);
    writeFileSync(path, original);
    const old = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'Object.defineProperty(process.versions,"node",{value:"22.0.0"});await import("./start.mjs")',
      ],
      { cwd, encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(old.status, 1);
    assert.match(old.stderr, /requires Node.js 24/);
    rmSync(join(cwd, "three.core.js"));
    const missing = spawnSync(process.execPath, ["start.mjs"], { cwd, encoding: "utf8", timeout: 30_000 });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /three.core.js[\s\S]*re-export/);
  });
});
