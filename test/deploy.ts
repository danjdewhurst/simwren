// Optional Docker acceptance test. Run from a trusted checkout with a local engine.
import { bundle } from "../src/cli/bundle.ts";
import { checkSaves } from "./deploy-saves.ts";
import { verifyDeployment } from "./verify-deploy.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Field } from "../examples/seed-dash/game.ts";
import type { View } from "../examples/tide-call/game.ts";
import { peer } from "./room-peer.ts";
import { addAssetExample, checkAssets } from "./asset-browser.ts";
import { writeMedia } from "../examples/assets/media.ts";
import { launchChrome } from "./chrome.ts";

const execute = promisify(execFile);
const proxy = { headers: { Host: "game.invalid:7443" }, origin: "https://game.invalid:7443" };
const tideSettings = ["--max-rooms", "2", "--origin", proxy.origin];
const candidates = new Set<string>();
const volume = "simwren-test-saves-" + randomUUID();
async function docker(...args: string[]) {
  return (await execute("docker", args, { timeout: 30_000 })).stdout.trim();
}

async function deploy(game: "seed-dash" | "tide-call" | "project", ...options: string[]) {
  const { stdout } = await execute(
    process.execPath,
    game === "project"
      ? ["node_modules/simwren/dist/src/cli/bin.js", "deploy", "--json", ...options]
      : ["examples/cli.ts", "deploy", "--game", game, "--json", ...options],
    { cwd: game === "project" ? project : process.cwd(), timeout: 480_000 },
  );
  const result = JSON.parse(stdout);
  assert.match(result.container, /^[a-f0-9]{64}$/);
  candidates.add(result.container);
  assert(result.ok && result.ready);
  assert.equal(result.game, game);
  assert.match(result.image, /^sha256:[a-f0-9]{64}$/);
  const inspect = JSON.parse(await docker("inspect", "--format", "{{json .HostConfig}}", result.container));
  assert.equal(inspect.ReadonlyRootfs, true);
  assert.equal(inspect.PortBindings["8080/tcp"][0].HostIp, "127.0.0.1");
  assert.equal(inspect.Memory, 256 * 1024 * 1024);
  assert.equal(
    await docker("inspect", "--format", "{{.Config.User}} {{.State.Health.Status}}", result.container),
    "node healthy",
  );
  const pageFile = game === "project" ? "dist/live/index.html" : "examples/" + game + "/index.html";
  assert.equal(await docker("exec", result.container, "stat", "-c", "%U:%G", pageFile), "node:node");
  const base = "http://127.0.0.1:" + result.port;
  const signal = AbortSignal.timeout(5000);
  const headers = result.origin ? proxy.headers : {};
  async function request(path: string) {
    return new Promise<{ status?: number; body: string }>((resolve, reject) => {
      get(base + path, { headers, signal }, response => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", chunk => {
          body += chunk;
        });
        response.on("error", reject);
        response.on("end", () => resolve({ status: response.statusCode, body }));
      }).on("error", reject);
    });
  }
  if (game === "tide-call") {
    assert.equal(result.origin, proxy.origin);
    assert.equal(result.maxRooms, 2);
    assert.equal((await fetch(base + "/", { signal })).status, 403);
  }
  const page = await request("/");
  assert.equal(page.status, 200);
  assert.match(
    page.body,
    game === "project" ? /Last Light/ : game === "seed-dash" ? /Seed Dash/ : /Tide Call/,
  );
  for (const path of ["/.env", "/package.json", "/dist/deploy/serve.js", "/.simwren/traces/match.json"]) {
    assert.equal((await request(path)).status, 404);
  }
  return {
    image: String(result.image),
    container: String(result.container),
    port: Number(result.port),
    url: "ws://127.0.0.1:" + result.port + "/play",
    data: result.data as string | undefined,
  };
}

async function host(container: string, action?: string, projectGame = false) {
  const { stdout } = await execute(
    process.execPath,
    [
      projectGame ? "node_modules/simwren/dist/src/cli/bin.js" : "examples/cli.ts",
      "host",
      container,
      ...(action ? ["--action", action] : []),
      "--json",
    ],
    { cwd: projectGame ? project : process.cwd(), timeout: 30000 },
  );
  const result = JSON.parse(stdout);
  assert.equal(result.container, container);
  assert.equal(result.ok, true);
  assert.equal(result.total, result.waiting + result.playing + result.paused);
  return result;
}

async function pair<T>(url: string, options?: typeof proxy) {
  const a = peer<T>(url, { type: "create" }, options);
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  const b = peer<T>(url, { type: "join", invite }, options);
  await Promise.all([a, b].map(p => p.until(f => f.phase === "playing")));
  return { a, b, invite };
}

// Include owner-only output in both Docker targets.
process.umask(0o077);
const root = await mkdtemp(join(tmpdir(), "simwren deployment "));
const project = join(root, "standalone");

async function checkProject() {
  await execute(process.execPath, ["dist/src/cli/bin.js", "create", project, "--json"]);
  const npm = process.env.npm_execpath;
  await execute(
    npm ? process.execPath : "npm",
    [
      ...(npm ? [npm] : []),
      "install",
      "--offline",
      "--no-save",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      resolve("node_modules/typescript"),
      resolve("node_modules/@types/node"),
    ],
    { cwd: project, timeout: 30000 },
  );
  await writeFile(join(project, ".env"), "PRIVATE_VALUE=example");
  // The generated game declares an image, a sprite sheet, a font and an audio clip.
  addAssetExample(project);
  // The image must stage every public SDK module that game rules can import, and each rule module of the game.
  const rules = join(project, "game.ts");
  await mkdir(join(project, "rules"));
  await writeFile(join(project, "rules/unit.ts"), 'export { physicsUnit } from "simwren/physics";\n');
  await writeFile(
    rules,
    'import { physicsUnit } from "./rules/unit.ts";\n' +
      (await readFile(rules, "utf8")) +
      'if (!(physicsUnit > 0)) throw new Error("Missing physics module.");\n',
  );
  // The client imports one nested module, so the page needs its URL. The rules stay on the server.
  await writeFile(join(project, "rules/shared.ts"), "export const shared = 1;\n");
  const client = join(project, "client.ts");
  await writeFile(
    client,
    'import { shared } from "./rules/shared.ts";\n' +
      (await readFile(client, "utf8")) +
      'if (shared !== 1) throw new Error("Missing shared module.");\n',
  );
  await writeFile(join(project, "assets/undeclared.png"), "do not copy");
  await unlink(join(project, "assets/chime.wav"));
  await assert.rejects(
    deploy("project"),
    (e: unknown) =>
      e instanceof Error &&
      "stdout" in e &&
      JSON.parse(String(e.stdout)).code === "assets" &&
      /Missing file assets\/chime\.wav/.test(String(e.stdout)),
  );
  writeMedia(project);
  // Exercise the real helper and image with no activation or external SSH server.
  const output = join(root, "candidate");
  await execute(
    process.execPath,
    ["node_modules/simwren/dist/src/cli/bin.js", "deploy", "--output", output, "--json"],
    { cwd: project },
  );
  const { body, hash } = bundle(join(output, "app"));
  const stage = execute(process.execPath, ["dist/src/cli/host-helper.js", "stage", "1", hash], {
    timeout: 420000,
  });
  stage.child.stdin?.end(body);
  const receipt = JSON.parse((await stage).stdout);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.hash, hash);
  assert.match(receipt.image, /^sha256:[a-f0-9]{64}$/);
  assert.equal(await docker("image", "inspect", "--format", "{{.Id}}", receipt.image), receipt.image);
  const hosted = await deploy("project", "--max-rooms", "1");
  const files = await docker("exec", hosted.container, "find", "/app/dist/live", "-type", "f");
  assert.deepEqual(
    files.split("\n").sort(),
    [
      "assets.json",
      "assets/chime.wav",
      "assets/lamps.png",
      "assets/star.ttf",
      "assets/wren.png",
      "client.js",
      "game.js",
      "index.html",
      "rules/unit.js",
      "simwren.js",
    ].map(name => "/app/dist/live/" + name),
  );
  assert.equal(
    await docker("exec", hosted.container, "find", "/app/dist/browser", "-type", "f"),
    "/app/dist/browser/rules/shared.js",
  );
  const base = "http://127.0.0.1:" + hosted.port;
  const shared = await fetch(base + "/rules/shared.js");
  assert.equal(shared.status, 200);
  assert.equal(await shared.text(), await readFile(join(project, "dist/rules/shared.js"), "utf8"));
  for (const [name, file] of [
    ["wren", "wren.png"],
    ["lamps", "lamps.png"],
    ["star", "star.ttf"],
    ["chime", "chime.wav"],
  ] as const) {
    const response = await fetch(base + "/assets/" + name);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      await readFile(join(project, "assets", file)),
    );
    const etag = response.headers.get("etag") ?? "";
    const cached = await fetch(base + "/assets/" + name, { headers: { "If-None-Match": etag } });
    assert.equal(cached.status, 304);
  }
  for (const path of [
    "/assets/hero",
    "/assets/undeclared",
    "/assets/wren.png",
    "/assets.json",
    "/game.js",
    "/simwren.js",
    "/rules/unit.js",
    "/rules/shared.ts",
  ]) {
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  // The image serves the optional audio player beside the asset loader.
  const player = await fetch(base + "/simwren-audio.js");
  assert.equal(player.status, 200);
  assert.equal(await player.text(), await readFile("dist/src/client/audio.js", "utf8"));
  // The starter import map names the prediction module. The image serves the staged copy.
  const predictor = await fetch(base + "/simwren-predict.js");
  assert.equal(predictor.status, 200);
  assert.equal(await predictor.text(), await readFile("dist/src/predict.js", "utf8"));
  const shapes = await fetch(base + "/simwren-input.js");
  assert.equal(shapes.status, 200);
  assert.equal(await shapes.text(), await readFile("dist/src/input.js", "utf8"));
  if (process.env.CHROME_PATH) {
    const browser = await launchChrome();
    try {
      await checkAssets(browser, base + "/", false);
    } finally {
      await browser.close();
    }
  } else {
    console.error("CHROME_PATH is unset: skipped the browser decode check for the container assets.");
  }
  const { a, b } = await pair<{
    lights: number;
    turn: number;
    step: number;
    match: string;
    winner: number | null;
  }>(hosted.url);
  assert.equal(await peer(hosted.url, { type: "create" }).closed, 4010);
  const match = a.frame.state.match;
  assert.notEqual(match, "offline");
  // The page compiles and serves, but a new match cannot start in this release.
  const source = join(project, "game.ts");
  const game = await readFile(source, "utf8");
  const broken = game.replace(
    /initial: .*?,\n/,
    'initial: () => { throw new Error("private game detail"); },\n',
  );
  assert.notEqual(broken, game);
  await writeFile(source, broken);
  await assert.rejects(
    deploy("project"),
    (e: unknown) =>
      e instanceof Error &&
      "stdout" in e &&
      JSON.parse(String(e.stdout)).code === "health" &&
      !String(e.stdout).includes("private game detail"),
  );
  while (a.frame.state.winner === null) {
    const { turn, step } = a.frame.state;
    const player = turn === 0 ? a : b;
    player.send({ match, step, take: 1 });
    await Promise.all([a, b].map(p => p.until(f => f.state.step === step + 1)));
  }
  assert.equal(b.frame.state.winner, 0);
  assert.equal(b.frame.state.lights, 0);
  assert.equal((await host(hosted.container, "drain", true)).playing, 1);
  a.socket.send(JSON.stringify({ type: "leave" }));
  assert.equal(await b.closed, 4004);
  assert.equal((await host(hosted.container, undefined, true)).total, 0);
  assert.equal(await peer(hosted.url, { type: "create" }).closed, 4011);
  assert.equal((await host(hosted.container, "open", true)).draining, false);
  await pair(hosted.url);
  await writeFile(source, game);
  await checkSaves(project, (...options) => deploy("project", ...options), docker, volume);
}

try {
  const tide = await deploy("tide-call", ...tideSettings);
  const { a, b, invite } = await pair<View>(tide.url, proxy);
  assert.equal((await host(tide.container)).draining, false);
  assert.equal((await host(tide.container, "drain")).draining, true);
  assert.equal(await peer(tide.url, { type: "create" }, proxy).closed, 4011);
  const left = a.frame.state.actions[0];
  assert(left);
  a.send(left);
  await a.until(f => f.state.pending === left.card);
  a.socket.terminate();
  await b.until(f => f.phase === "paused");
  assert.equal((await host(tide.container)).paused, 1);
  const back = peer<View>(tide.url, { type: "resume", token: a.seat.token }, proxy);
  const after = await back.until(f => f.phase === "playing");
  assert.equal(after.state.pending, left.card);
  assert.equal(after.state.dealId, left.dealId);
  await b.until(f => f.phase === "playing");

  // A failed update on the occupied port must leave the original game playable.
  await assert.rejects(
    deploy("seed-dash", "--image", tide.image, "--port", String(tide.port)),
    (e: unknown) => e instanceof Error && "stdout" in e && JSON.parse(String(e.stdout)).code === "start",
  );
  b.send(b.frame.state.actions[0]);
  await back.until(f => f.state.last?.round === 1);
  for (let round = 2; round <= 5; round++) {
    await b.until(f => f.state.round === round);
    back.send(back.frame.state.actions[0]);
    b.send(b.frame.state.actions[0]);
    await back.until(f => f.state.last?.round === round);
  }
  assert.notEqual(back.frame.state.winner, null);
  assert.equal((await host(tide.container)).playing, 1);
  const dash = await deploy("seed-dash", "--image", tide.image);
  const players = await pair<Field>(dash.url);
  players.a.send({ x: 6, y: 4 });
  await players.b.until(f => f.state.birds[0]?.score === 1);
  await docker("stop", "--time", "5", tide.container);
  assert.equal(await back.closed, 1001);
  assert.equal(await b.closed, 1001);
  const logs = await docker("logs", tide.container);
  for (const secret of [invite, a.seat.token, b.seat.token, back.seat.token, left.dealId])
    assert(!logs.includes(secret));
  assert(logs.includes('"type":"resumed"') && logs.includes('"type":"stopped"'));
  // Restore the known image on the old port. Previous seats must be invalid.
  const rollback = await deploy(
    "tide-call",
    ...tideSettings,
    "--image",
    tide.image,
    "--port",
    String(tide.port),
  );
  assert.equal(rollback.image, tide.image);
  assert.equal((await host(rollback.container)).draining, false);
  assert.equal(await peer(rollback.url, { type: "resume", token: back.seat.token }, proxy).closed, 4003);
  const fresh = await pair<View>(rollback.url, proxy);
  await pair(rollback.url, proxy);
  assert.equal(await peer(rollback.url, { type: "create" }, proxy).closed, 4010);
  assert.notEqual(fresh.a.frame.state.dealId, left.dealId);
  players.b.send({ x: 0, y: 0 });
  await players.a.until(f => f.state.birds[1]?.target.x === 0);
  await verifyDeployment(root, dash);
  assert.equal((await host(dash.container)).playing, 1);
  await checkProject();
  console.log(
    "Both examples, a standalone game, player saves, seat recovery, admission control, failed updates, shutdown and rollback passed.",
  );
} finally {
  const cleaned = await Promise.allSettled(Array.from(candidates, id => docker("rm", "--force", id)));
  // Force ignores a volume that the test did not reach. A volume in use still fails.
  await docker("volume", "rm", "--force", volume);
  await rm(root, { recursive: true, force: true });
  assert(
    cleaned.every(result => result.status === "fulfilled"),
    "Check test containers for cleanup failures.",
  );
}
