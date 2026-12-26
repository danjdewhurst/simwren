import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { deployCommand, hostCommand } from "../deploy/cli.ts";
import { settings, startFailures } from "../deploy/config.ts";
import { control, startControl } from "../deploy/control.ts";
import { createArgs } from "../deploy/docker.ts";
import { probe } from "../deploy/probe.ts";
import { health, hostOptions } from "../deploy/runtime.ts";
import { createAlphaHost } from "../deploy/serve.ts";
import { game } from "../examples/seed-dash/game.ts";
import { runCli } from "../src/cli/cli.ts";
import { defineProject } from "../src/project.ts";
import { roomClientFiles } from "../src/server/client-files.ts";
import { createRoomHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";
import type { RoomEvent } from "../src/server/rooms.ts";
import { createLocalSaveStore } from "../src/server/saves.ts";
import { createSqliteSaveStore } from "../src/server/sqlite.ts";
import { capture, commandHere, invokeHere, parseResult } from "./cli-process.ts";
import { assertNoDevRoutes } from "./dev-routes.ts";
import { peer } from "./room-peer.ts";
import { type Tally, tally, tallySaves } from "./save-game.ts";
import { pair, score } from "./save-peers.ts";

// A test must never start Docker even if validation regresses.
const noEngine = { DOCKER_HOST: "tcp://example.invalid:2375", PATH: "" };

/** Run a step with other environment variables. An undefined value removes one. */
async function withEnv<Result>(env: NodeJS.ProcessEnv, step: () => Promise<Result>) {
  const set = (values: NodeJS.ProcessEnv) => {
    for (const [name, value] of Object.entries(values))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  };
  const before = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
  set(env);
  return step().finally(() => set(before));
}

/** Check a command that fails before it needs an engine. */
async function refuse(args: string[]) {
  const output = await withEnv(noEngine, () => invokeHere([...args, "--json"]));
  parseResult(output, 2);
  assert(!JSON.stringify(output).includes("secret"));
}

/** Run a valid command in a new process without an engine. */
function withoutEngine(args: string[]) {
  const child = spawnSync(process.execPath, ["examples/cli.ts", ...args, "--json"], {
    env: { ...process.env, ...noEngine },
    encoding: "utf8",
    timeout: 30_000,
  });
  return parseResult(child, 1).code;
}

test("deploy checks arguments and fails closed without a local engine", async () => {
  assert.match((await commandHere(["deploy", "--help"])).help, /--image/);
  for (const args of [
    ["--game", "other"],
    ["--port=-1"],
    ["--port", "65536"],
    ["--origin", "https://user:secret@example.invalid"],
    ["--image", "untrusted:latest"],
    ["--max-rooms", "0"],
    ["--port", "4", "--port", "5"],
  ])
    await refuse(["deploy", ...args]);
  assert.equal(withoutEngine(["deploy", "--game", "seed-dash"]), "docker");
});

test("the image and CLI share limits and deploy a read-only host on loopback", () => {
  const config = settings();
  assert.equal(config.game, "seed-dash");
  assert.equal(config.maxRooms, 16);
  assert.equal(config.origin, undefined);
  for (const value of ["-1", "0", "65", "1.5", "0x10", "1e1", ""]) {
    assert.throws(() => settings(undefined, value));
  }
  for (const origin of [
    "http://game.invalid",
    "https://game.invalid/",
    "https://game.invalid?x",
    "https://game.invalid#x",
    "null",
    "file:///tmp",
  ]) {
    assert.throws(() => settings(undefined, undefined, origin));
  }
  const args = createArgs({ ...config, port: 0 }, "image", "candidate", "file");
  for (const flag of [
    "--pull=never",
    "--read-only",
    "--cpus=1",
    "--pids-limit=96",
    "--cap-drop=ALL",
    "--memory=256m",
    "--security-opt=no-new-privileges=true",
    "--log-opt=max-file=3",
  ]) {
    assert(args.includes(flag));
  }
  assert.equal(args[args.indexOf("--publish") + 1], "127.0.0.1::8080");
  assert.equal(args.at(-1), "image");
  assert(!args.some(s => s.includes("ORIGIN")));
  const proxy = createArgs(
    { ...settings("tide-call", "64", "https://game.invalid:9443"), port: 3210 },
    "image",
    "candidate",
    "file",
  );
  assert(proxy.includes("127.0.0.1:3210:8080"));
  assert(proxy.includes("SIMWREN_ORIGIN=https://game.invalid:9443"));
  assert(proxy.includes("SIMWREN_GAME=tide-call"));
});

test("the alpha host enforces a configured proxy origin for both assets and the socket", {
  timeout: 8000,
}, async t => {
  const host = "game.invalid:9443";
  const origin = "https://" + host;
  const events: RoomEvent[] = [];
  const alpha = createAlphaHost(settings("tide-call", "1", origin), event => events.push(event));
  const { port, close } = await listenHost(alpha, 0, "127.0.0.1");
  t.after(close);
  const base = "http://127.0.0.1:" + port;
  const endpoint = "ws://127.0.0.1:" + port + "/play";
  assert.deepEqual(await (await fetch(base + "/healthz")).json(), { ok: true });
  assert.equal((await fetch(base + "/")).status, 403);
  async function status(path: string, headers: Record<string, string>) {
    const req = get(base + path, { headers, signal: t.signal });
    const [response] = await once(req, "response");
    response.resume();
    return response.statusCode;
  }
  const headers = { Host: host };
  assert.equal(await status("/", headers), 200);
  assert.equal(await status("/client.js", { ...headers, Origin: origin }), 200);
  assert.equal(await status("/client.js", { ...headers, Origin: "http://" + host }), 403);
  assert.equal(await status("/", { "X-Forwarded-Host": host }), 403);
  // A platform probe can use any Host. No other path opens with it.
  assert.equal(await status("/healthz", { Host: "10.0.0.1:8080" }), 200);
  assert.equal(await status("/healthz?probe", { Host: "10.0.0.1:8080" }), 403);
  assert.equal(await status("/", { Host: "10.0.0.1:8080" }), 403);
  assert.equal((await fetch(base + "/healthz", { method: "POST" })).status, 403);
  assert.equal(await status("/deploy/health.json", headers), 404);
  for (const options of [
    {},
    { headers },
    { headers, origin: "http://" + host },
    { headers, origin: "https://other.invalid" },
  ]) {
    assert.equal(await peer(endpoint, { type: "create" }, options).closed, 1008);
  }
  assert.equal(events.length, 0);
  const options = { headers, origin };
  const creator = peer(endpoint, { type: "create" }, options);
  const first = await creator.until(f => f.phase === "waiting");
  const invite = creator.seat.invite;
  assert(invite);
  assert.equal(await peer(endpoint, { type: "create" }, options).closed, 4010);
  const guest = peer(endpoint, { type: "join", invite }, options);
  await guest.until(f => f.tick > 0);
  creator.socket.terminate();
  await guest.until(f => f.phase === "paused");
  const back = peer(endpoint, { type: "resume", token: creator.seat.token }, options);
  await back.until(f => f.phase === "playing");
  assert(alpha.rooms.close(first.roomId));
  assert.equal(await guest.closed, 4004);
  assert.deepEqual(
    events.map(e => e.type),
    ["joined", "joined", "disconnected", "resumed", "closed"],
  );
  for (const event of events) {
    assert.equal(event.roomId, first.roomId);
    assert.deepEqual(
      Object.keys(event).sort(),
      [event.type === "closed" ? "code" : "slot", "roomId", "phase", "tick", "connected", "type"].sort(),
    );
  }
  for (const secret of [invite, creator.seat.token, guest.seat.token, back.seat.token])
    assert(!JSON.stringify(events).includes(secret));
});

test("a loopback deployment accepts a mapped port and refuses unrelated hosts", {
  timeout: 6000,
}, async t => {
  const alpha = createAlphaHost(settings(), () => {});
  const { port, close } = await listenHost(alpha, 0, "127.0.0.1");
  t.after(close);
  const base = "http://127.0.0.1:" + port;
  const endpoint = "ws://127.0.0.1:" + port + "/play";
  assert.match(await (await fetch(base + "/")).text(), /Seed Dash/);
  assert.equal((await fetch(base + "/", { method: "POST" })).status, 403);
  assert.equal((await fetch(base + "/", { headers: { Origin: "https://game.invalid" } })).status, 403);
  assert.equal(await peer(endpoint, { type: "create" }, { headers: { Host: "other.invalid" } }).closed, 1008);
  const creator = peer(endpoint, { type: "create" }, { origin: base });
  await creator.until(f => f.phase === "waiting");
  assert(creator.seat.invite);
});

test("deployed hosts serve no developer routes, overlay or diagnostics", { timeout: 10000 }, async t => {
  const settingsFor = (game: string) => settings(game);
  // The image serves the examples or one game project. Probe both kinds of host.
  const project = defineProject(game, {
    gameId: "seed-dash",
    rulesRevision: "1",
    bots: [state => state.seed, () => null],
    maxTicks: 500,
    done: state => state.winner !== null,
  });
  assert(project.createRoomHost);
  const projectHost = project.createRoomHost(
    {
      "/": ["text/html", "examples/seed-dash/index.html"],
      "/client.js": ["text/javascript", "dist/examples/seed-dash/client.js"],
      ...health,
      ...roomClientFiles(),
    },
    hostOptions(settingsFor("seed-dash"), () => {}),
  );
  for (const host of [
    createAlphaHost(settingsFor("seed-dash"), () => {}),
    createAlphaHost(settingsFor("tide-call"), () => {}),
    projectHost,
  ]) {
    const { port, close } = await listenHost(host, 0, "127.0.0.1");
    t.after(close);
    const base = "http://127.0.0.1:" + port;
    await assertNoDevRoutes(base);
    // Player snapshots carry the room state only, never step timing.
    const creator = peer("ws://127.0.0.1:" + port + "/play", { type: "create" }, { origin: base });
    const frame = await creator.until(f => f.phase === "waiting");
    assert.doesNotMatch(JSON.stringify(frame), /simulation|meanMs|generation/);
    creator.socket.terminate();
  }
});

/** Follow the static imports of a built module, including SDK self-references. */
function staticImports(entry: string) {
  const seen = new Set<string>();
  const pending = [resolve(entry)];
  for (let file = pending.pop(); file; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const [, from, sideEffect] of source.matchAll(
      /^\s*(?:import|export)\s[^"';]*?from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']/gm,
    )) {
      const specifier = from ?? sideEffect ?? "";
      if (specifier.startsWith(".")) pending.push(resolve(dirname(file), specifier));
      else if (specifier.startsWith("simwren")) pending.push(fileURLToPath(import.meta.resolve(specifier)));
    }
  }
  return [...seen].map(file => relative(".", file).split(sep).join("/"));
}

test("the image entry points import no developer modules", async () => {
  for (const entry of ["dist/deploy/serve.js", "dist/deploy/project.js"]) {
    const files = staticImports(entry);
    assert(
      files.includes("dist/src/server.js") || files.some(file => file.startsWith("dist/src/server/")),
      entry,
    );
    assert.deepEqual(
      files.filter(file => /devtools\/|dist\/src\/dev\.js$/.test(file)),
      [],
      entry,
    );
  }
  const ignore = await readFile("docker/Dockerfile.dockerignore", "utf8");
  assert.doesNotMatch(ignore, /devtools|dist\/src\/dev\.js/);
});

test("startup checks each seat on a disposable host with the selected access policy", {
  timeout: 15000,
}, async () => {
  for (const config of [settings(), settings("tide-call", "1", "https://game.invalid:7443")]) {
    const events: RoomEvent[] = [];
    const host = createAlphaHost(config, event => events.push(event));
    await probe(host, config);
    assert.equal(host.server.listening, false);
    assert.deepEqual(host.rooms.list(), []);
    assert.equal(events.filter(event => event.type === "joined").length, 2);
    assert.equal(events.at(-1)?.type, "closed");
  }
});

const probeFiles: Parameters<typeof createRoomHost>[1] = {
  ...health,
  "/": ["text/html", "examples/seed-dash/index.html"],
  "/client.js": ["text/javascript", "dist/examples/seed-dash/client.js"],
};

// A read-only folder copies the effect of a container without a volume. Root can write to it anyway.
const readOnlyFolder = process.platform !== "win32" && process.getuid?.() !== 0;

async function saveFolder(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "simwren-deploy-saves-"));
  t.after(async () => {
    await chmod(root, 0o700);
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("startup rejects a host that cannot open its player saves", {
  skip: !readOnlyFolder,
  timeout: 30_000,
}, async t => {
  const root = await saveFolder(t);
  const config = settings("seed-dash", "1");
  const host = createRoomHost(tally, probeFiles, {
    ...hostOptions(config, () => {}),
    saves: tallySaves(createLocalSaveStore(join(root, "saves"))),
  });
  await chmod(root, 0o500);
  await assert.rejects(probe(host, config), /save store cannot open/);
  assert.equal(host.server.listening, false);
  assert.deepEqual(host.rooms.list(), []);
});

test("startup writes no save for its players when progress changes without input", {
  timeout: 30_000,
}, async t => {
  const directory = join(await saveFolder(t), "saves");
  const config = settings("seed-dash", "1");
  const create = () => {
    const seen = { steps: 0, writes: 0 };
    const store = createLocalSaveStore(directory);
    const host = createRoomHost(
      {
        ...tally,
        step(state: Tally, frame: readonly (number | null)[]) {
          seen.steps++;
          return tally.step(state, frame);
        },
        view(state: Tally, slot: number) {
          // The room starts its timer and then sends the first playing frame. Block here until the timer is due, so
          // Node runs a step before the startup check can read that frame and close the host.
          if (slot === 1 && !seen.steps) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
          return state;
        },
      },
      probeFiles,
      {
        ...hostOptions(config, () => {}),
        saves: {
          ...tallySaves({
            ...store,
            write(gameId, key, text) {
              seen.writes++;
              return store.write(gameId, key, text);
            },
          }),
          progress: state => ({ points: state.steps }),
        },
      },
    );
    return { host, seen };
  };
  const checked = create();
  await probe(checked.host, config);
  assert(checked.seen.steps > 0);
  assert.equal(checked.seen.writes, 0);
  assert.deepEqual(await readdir(directory), []);
  // The live host still writes them.
  const live = create();
  const { port, close } = await listenHost(live.host, 0, "127.0.0.1");
  t.after(() => close().catch(() => {}));
  const { a } = await pair(`ws://127.0.0.1:${port}/play`);
  await a.until(f => f.state.steps > 1);
  await close();
  assert(live.seen.writes >= 2);
  assert.equal((await readdir(join(directory, "tally"))).length, 2);
});

test("startup leaves no save or lock, and the next host keeps player progress", {
  timeout: 30_000,
}, async t => {
  const directory = join(await saveFolder(t), "saves");
  const config = settings("seed-dash", "1");
  const create = () =>
    createRoomHost(tally, probeFiles, {
      ...hostOptions(config, () => {}),
      saves: tallySaves(createLocalSaveStore(directory)),
    });
  await probe(create(), config);
  assert.deepEqual(await readdir(directory), []);
  let profile: string | undefined;
  for (const points of [0, 1]) {
    // Each start of the container runs the check again.
    await probe(create(), config);
    const { port, close } = await listenHost(create(), 0, "127.0.0.1");
    t.after(() => close().catch(() => {}));
    const { a } = await pair(`ws://127.0.0.1:${port}/play`, profile);
    assert.equal(a.frame.state.points[0], points);
    profile ??= a.seat.profile;
    await score(a, points + 1);
    await close();
  }
});

test("the image names the save store only when that store cannot open", {
  skip: !readOnlyFolder,
  timeout: 60_000,
}, async t => {
  const root = await saveFolder(t);
  await mkdir(join(root, "data"), { mode: 0o500 });
  await createSqliteSaveStore(join(root, "existing")).close();
  await chmod(join(root, "existing"), 0o400);
  const asset = join(root, "client.js");
  await writeFile(asset, "", { mode: 0 });
  const unreadable = { ...probeFiles, "/client.js": ["text/javascript", asset] };
  // The local store opens at the first player. The SQLite store opens with the host, as the assets do.
  const neutral =
    /The host cannot open or write a file\..*Check the game assets\. If the game has player saves/;
  for (const [store, files, message, path = "data/saves"] of [
    ["createLocalSaveStore", probeFiles, /The player save store cannot open\./],
    ["createSqliteSaveStore", probeFiles, neutral],
    // The host can read this file but not write to it.
    ["createSqliteSaveStore", probeFiles, neutral, "existing"],
    ["createLocalSaveStore", unreadable, neutral],
  ] as const) {
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { hostOptions, runImage } from "./deploy/runtime.ts";
         import { createRoomHost, ${store} } from "./src/server/index.ts";
         import { tally, tallySaves } from "./test/save-game.ts";
         await runImage("project", (config, report) => createRoomHost(tally, ${JSON.stringify(files)}, {
           ...hostOptions(config, report), saves: tallySaves(${store}(process.env.SAVE_PATH)),
         }));`,
      ],
      {
        env: { ...process.env, SIMWREN_GAME: "project", SAVE_PATH: join(root, path) },
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, message, store);
    assert.match(child.stderr, /deploy --data NAME/);
    if (message === neutral) assert.doesNotMatch(child.stderr, /save store/);
    assert.doesNotMatch(child.stdout, /"ready"/);
  }
});

test("the image caps connections just above its player seats", { timeout: 60_000 }, () => {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { hostOptions, runImage } from "./deploy/runtime.ts";
       import { createRoomHost } from "./src/server/index.ts";
       import { tally } from "./test/save-game.ts";
       let host;
       await runImage("project", (config, report) =>
         (host = createRoomHost(tally, ${JSON.stringify(probeFiles)}, hostOptions(config, report))));
       console.log(JSON.stringify({ limit: host.server.maxConnections }));
       process.emit("SIGTERM");`,
    ],
    {
      env: {
        ...process.env,
        SIMWREN_GAME: "project",
        SIMWREN_MAX_ROOMS: "3",
        PORT: "0",
        SIMWREN_CONTROL: "",
      },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  assert.equal(child.status, 0, child.stderr);
  // Three rooms of two players, and room for 64 asset requests.
  assert(child.stdout.split("\n").includes('{"limit":70}'), child.stdout);
});

test("startup accepts a host that sends partial snapshots", { timeout: 15000 }, async () => {
  const config = settings("seed-dash", "1");
  const partial = {
    slots: 2,
    tickMs: 50,
    initial: () => ({ entities: [{ id: 1, x: 0 }] }),
    accepts: (_: unknown): _ is never => false,
    step: (state: { entities: { id: number; x: number }[] }) => ({
      entities: state.entities.map(({ id, x }) => ({ id, x: x + 1 })),
    }),
  };
  await probe(
    createRoomHost(partial, probeFiles, { ...hostOptions(config, () => {}), partial: true }),
    config,
  );
});

test("startup rejects missing policies, assets, incorrect limits and broken game initialization", {
  timeout: 15000,
}, async () => {
  const config = settings("seed-dash", "1");
  const options = hostOptions(config, () => {});
  const fail = (): never => {
    throw new Error("private game detail");
  };
  const single = { ...game, slots: 1 };
  await probe(createRoomHost(single, probeFiles, options), config);
  for (const host of [
    createRoomHost(game, probeFiles),
    createRoomHost(game, health, options),
    createRoomHost(single, probeFiles, { ...options, maxRooms: 2 }),
    createRoomHost({ ...game, initial: fail }, probeFiles, options),
    createRoomHost({ ...game, view: (state, slot) => (slot === 0 ? state : fail()) }, probeFiles, options),
  ]) {
    await assert.rejects(probe(host, config), /host policy|game asset|private match|room capacity/);
    assert.equal(host.server.listening, false);
    assert.deepEqual(host.rooms.list(), []);
    assert.equal(host.sockets.clients.size, 0);
  }
});

test("host requires a full deployment ID and an explicit action to change admission", async () => {
  assert.match((await commandHere(["host", "--help"])).help, /status\|drain\|open/);
  for (const args of [[], ["name"], ["a".repeat(12)], ["a".repeat(64), "--action", "delete"]])
    await refuse(["host", ...args]);
  assert.equal(withoutEngine(["host", "a".repeat(64)]), "host");
});

test("private control pauses only new rooms and reports aggregate counts", {
  timeout: 8000,
  skip: process.platform !== "linux",
}, async t => {
  const host = createAlphaHost(settings(), () => {});
  const { port, close } = await listenHost(host, 0, "127.0.0.1");
  t.after(close);
  const endpoint = "ws://127.0.0.1:" + port + "/play";
  const path = "\0simwren-test-" + randomUUID();
  const changes: boolean[] = [];
  const stop = await startControl(host, value => changes.push(value), path);
  t.after(() => {
    stop();
  });
  const status = async (action: Parameters<typeof control>[0] = "status") =>
    JSON.parse(await control(action, path));
  const empty = { draining: false, waiting: 0, playing: 0, paused: 0 };
  assert.deepEqual(await status(), empty);
  assert.equal((await fetch("http://127.0.0.1:" + port + "/drain", { method: "POST" })).status, 403);
  assert.deepEqual(await status(), empty);
  const a = peer(endpoint, { type: "create" });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  assert.deepEqual(await status("drain"), { ...empty, draining: true, waiting: 1 });
  assert.deepEqual(await status("drain"), await status());
  assert.equal(await peer(endpoint, { type: "create" }).closed, 4011);
  const b = peer(endpoint, { type: "join", invite });
  await b.until(f => f.phase === "playing");
  assert.deepEqual(await status(), { ...empty, draining: true, playing: 1 });
  a.socket.terminate();
  await b.until(f => f.phase === "paused");
  assert.deepEqual(await status(), { ...empty, draining: true, paused: 1 });
  const back = peer(endpoint, { type: "resume", token: a.seat.token });
  await back.until(f => f.phase === "playing");
  assert(host.rooms.close(back.frame.roomId));
  assert.deepEqual(await status(), { ...empty, draining: true });
  assert.equal(await peer(endpoint, { type: "create" }).closed, 4011);
  assert.deepEqual(await status("open"), empty);
  assert.deepEqual(changes, [true, false]);
  await peer(endpoint, { type: "create" }).until(f => f.phase === "waiting");
});

test("startup verifies all 64 slots and accepts a null private view", { timeout: 15_000 }, async () => {
  const config = settings("seed-dash", "64", "https://game.invalid:7443");
  const views = new Set<number>();
  const joined = new Set<number>();
  const host = createRoomHost(
    {
      slots: 64,
      tickMs: 3000,
      initial: () => 0,
      step: state => state + 1,
      accepts: (_): _ is never => false,
      view: (state, slot) => {
        views.add(slot);
        return slot === 0 ? null : { state, slot };
      },
    },
    probeFiles,
    hostOptions(config, event => {
      if (event.type === "joined") joined.add(event.slot);
    }),
  );
  await probe(host, config);
  assert.equal(host.rooms.capacity, 4096);
  assert.equal(joined.size, 64);
  assert.deepEqual(views, joined);
  assert.equal(host.server.listening, false);
  assert.deepEqual(host.rooms.list(), []);
});

test("a lost create response cleans up only a verified candidate", {
  skip: process.platform === "win32",
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "simwren-docker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const image = "sha256:" + "a".repeat(64);
  const id = "b".repeat(64);
  await writeFile(
    join(dir, "docker"),
    `#!/bin/sh
set -eu
[ "$DOCKER_BUILDKIT" = 1 ] || exit 2
if [ "$1" = --config ]; then
  [ "$2" != "$DOCKER_CONFIG" ] && [ -d "$2" ] || exit 2
  shift 2
  isolated=yes
fi
case "$1" in
  info) echo local ;;
  image) echo examples-v1 ;;
  create)
    [ "$isolated" = yes ] || exit 2
    while [ "$1" != --name ]; do shift; done
    case "$*" in *"org.simwren.candidate=$2"*) echo "$2" > "$PATH/name";; esac
    exit 1 ;;
  container)
    read -r name < "$PATH/name"
    [ "$5" = "$name" ] || exit 2
    if [ ! -f "$PATH/checked" ]; then echo first > "$PATH/checked"; exit 1; fi
    if [ "$MATCH" = no ]; then name=unrelated; fi
    echo "${id} ${image} $name" ;;
  rm) echo "$*" >> "$PATH/removed" ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  for (const match of ["yes", "no"]) {
    const result = spawnSync(process.execPath, ["examples/cli.ts", "deploy", "--image", image, "--json"], {
      env: {
        NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
        PATH: dir,
        DOCKER_CONFIG: dir,
        DOCKER_HOST: "unix:///fake.sock",
        DOCKER_BUILDKIT: "0",
        MATCH: match,
      },
      encoding: "utf8",
      timeout: 8000,
    });
    assert.equal(result.status, 1, result.stderr);
    const failure = JSON.parse(result.stdout);
    assert.equal(failure.code, "start");
    const name = (await readFile(join(dir, "name"), "utf8")).trim();
    if (match === "no") assert(failure.nextStep.includes(name));
    assert.equal(await readFile(join(dir, "removed"), "utf8"), "rm --force " + id + "\n");
  }
});

test("deploy --data mounts one named volume and changes no other argument", () => {
  const config = { ...settings(undefined, undefined, undefined, "project"), port: 0 };
  const plain = createArgs(config, "image", "candidate", "file");
  const args = createArgs({ ...config, data: "my-game.saves" }, "image", "candidate", "file");
  assert(!plain.some(arg => arg.includes("/app/data")));
  assert.deepEqual(args, [
    ...plain.slice(0, -1),
    "--mount",
    "type=volume,src=my-game.saves,dst=/app/data",
    "image",
  ]);
  assert(args.includes("--read-only"));
});

/** Run the project CLI with a fake Docker that logs each call. `env` changes its answers. */
async function fakeEngine(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "simwren-docker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer((_, res) => res.end('{"ok":true}'));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address === "object");
  const image = "sha256:" + "a".repeat(64);
  const id = "b".repeat(64);
  // After the start, the engine also lists the new container and any one that LATE names.
  await writeFile(
    join(dir, "docker"),
    `#!/bin/sh
echo "$*" >> "$PATH/log"
if [ "$1" = --config ]; then shift 2; fi
case "$1" in
  info) echo local ;;
  image) echo "\${IMAGE-project-v1}" ;;
  container) echo "\${CONTAINER-1}" ;;
  ps)
    [ "$PS" != fail ] || exit 1
    if [ -f "$PATH/started" ]; then printf "${id.slice(0, 12)}\\n$LATE"; else printf "$PS"; fi ;;
  create)
    while [ "$1" != --cidfile ]; do shift; done
    echo ${id} > "$2"; echo ${id} ;;
  start) : > "$PATH/started"; echo ${id} ;;
  inspect) echo "\${STATE-running healthy}" ;;
  port) echo 127.0.0.1:${address.port} ;;
  logs) printf "$LOG" >&2 ;;
  exec) echo '{"draining":false,"waiting":0,"playing":0,"paused":0}' ;;
  rm) ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 },
  );
  const reset = async () => {
    await writeFile(join(dir, "log"), "");
    await rm(join(dir, "started"), { force: true });
  };
  const answer = async (child: { status: number | null; stdout: string; stderr: string }) => ({
    ...child,
    result: JSON.parse(child.stdout),
    log: await readFile(join(dir, "log"), "utf8"),
  });
  /** Run the installed command in a new process. */
  async function launch(args: string[], env: Record<string, string> = {}) {
    await reset();
    // The fake health route runs in this process, so do not block it.
    const child = spawn(process.execPath, [resolve("src/cli/bin.ts"), ...args, "--json"], {
      cwd: dir,
      env: {
        NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
        PATH: dir,
        DOCKER_HOST: "unix:///fake.sock",
        ...env,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
    const [status] = await once(child, "close", { signal: t.signal });
    return answer({ status, stdout, stderr });
  }
  /** Run the same command in this process. */
  async function run(args: string[], env: Record<string, string> = {}) {
    await reset();
    const engine = { PATH: dir, DOCKER_HOST: "unix:///fake.sock", ...env };
    const command = () => runCli([...args, "--json"], [deployCommand("project"), hostCommand], "simwren");
    return answer(
      await withEnv({ DOCKER_CONTEXT: undefined, BUILDX_BUILDER: undefined, ...engine }, () =>
        capture(command),
      ),
    );
  }
  const deployArgs = (args: string[]) => ["deploy", "--image", image, ...args];
  const deploy = (args: string[], env?: Record<string, string>) => run(deployArgs(args), env);
  return { id, port: address.port, launch, run, deploy, deployArgs };
}

test("deploy --data takes a volume name for a project and refuses a volume in use", {
  skip: process.platform === "win32",
  timeout: 60_000,
}, async t => {
  const { id, deploy, deployArgs, launch } = await fakeEngine(t);
  const started = await launch(deployArgs(["--data", "game-saves"]));
  assert.equal(started.status, 0);
  assert.equal(started.result.data, "game-saves");
  assert.match(started.log, /^ps --quiet --filter volume=game-saves$/m);
  assert.match(started.log, /^--config .* --mount type=volume,src=game-saves,dst=\/app\/data sha256:/m);

  const busy = await deploy(["--data", "game-saves"], { PS: "0123456789ab\\nba9876543210" });
  assert.equal(busy.status, 1);
  assert.equal(busy.result.code, "data");
  assert.match(busy.result.reason, /running container uses the volume game-saves/);
  assert.match(busy.result.nextStep, /stop 0123456789ab, ba9876543210, then/);
  // An engine that cannot answer does not prove that the volume is free.
  const unknown = await deploy(["--data", "game-saves"], { PS: "fail" });
  assert.equal(unknown.result.code, "data");
  for (const { log } of [busy, unknown]) assert.doesNotMatch(log, / create |^start|^rm/m);

  // Another deploy command passed the same check and started its container first.
  const raced = await deploy(["--data", "game-saves"], { LATE: "0123456789ab" });
  assert.equal(raced.status, 1);
  assert.equal(raced.result.code, "data");
  assert.match(raced.result.nextStep, /stop 0123456789ab, then/);
  assert(raced.log.endsWith(`rm --force ${id}\n`), raced.log);

  const plain = await deploy([]);
  assert.equal(plain.status, 0);
  assert(!("data" in plain.result));
  assert.doesNotMatch(plain.log, /^ps|--mount/m);

  for (const name of ["/srv/saves", "./data", "../data", "a", "-saves", "a,readonly", "a:b", "a b", "é1"]) {
    const { status, result, log } = await deploy(["--data=" + name]);
    assert.deepEqual([status, result.code, log], [2, "usage", ""], name);
  }
  // Only a project image takes a volume, so the checkout refuses the option.
  await refuse(["deploy", "--data", "game-saves"]);
});

test("deploy and host use only a local engine and the images, ports and containers of this CLI", {
  skip: process.platform === "win32",
  timeout: 60_000,
}, async t => {
  const { id, port, launch, run, deploy } = await fakeEngine(t);
  const remote = { DOCKER_HOST: "tcp://127.0.0.1:2375" };
  for (const { result, log } of [await deploy([], remote), await run(["host", id], remote)]) {
    assert(["docker", "host"].includes(result.code), result.code);
    assert.equal(log, "");
  }
  for (const label of ["", "examples-v1"]) {
    const { result, log } = await deploy([], { IMAGE: label });
    assert.equal(result.code, "image", label);
    assert.doesNotMatch(log, / create |^start/m);
  }
  assert.equal((await deploy(["--port", String(port)])).status, 0);
  const moved = await deploy(["--port", "1"]);
  assert.equal(moved.result.code, "health");
  assert(moved.log.endsWith(`rm --force ${id}\n`), moved.log);

  assert.equal((await launch(["host", id])).result.total, 0);
  const foreign = await run(["host", id, "--action", "drain"], { CONTAINER: "" });
  assert.equal(foreign.result.code, "host");
  assert.doesNotMatch(foreign.log, /^exec/m);
});

test("a failed deployment reports the log of its container before it removes it", {
  skip: process.platform === "win32",
  timeout: 60_000,
}, async t => {
  const { id, deploy, deployArgs, launch } = await fakeEngine(t);
  const old = Array.from({ length: 60 }, (_, i) => `old line ${i}`).join("\\n");
  const LOG = `${old}\\n${startFailures.saves}\\nError: private game detail\\n`;
  const failed = await launch(deployArgs([]), { STATE: "exited unhealthy", LOG });
  assert.equal(failed.status, 1);
  assert.equal(failed.result.code, "health");
  assert.equal(failed.result.reason, startFailures.saves);
  assert.match(failed.log, new RegExp(`^logs --tail 100 ${id}\nrm --force ${id}\n$`, "m"));
  // The result can go to a public log. The game wrote the other lines, so only stderr has them.
  assert.doesNotMatch(failed.stdout, /private game detail|old line/);
  assert.match(failed.stderr, /^Error: private game detail$/m);
  assert.doesNotMatch(failed.stderr, /old line 5$/m);
  const other = await deploy([], { STATE: "exited unhealthy", LOG: "private game detail" });
  assert.equal(other.result.reason, "Deployment failed at health.");
  assert.match(other.stderr, /^private game detail$/m);
});

test("a host that cannot start prints the error of the game", { timeout: 30_000 }, () => {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { runImage } from "./deploy/runtime.ts";
       await runImage("project", () => { throw new Error("Missing deck.json"); });`,
    ],
    { env: { ...process.env, SIMWREN_GAME: "project" }, encoding: "utf8", timeout: 20_000 },
  );
  assert.equal(child.status, 1);
  // The deploy command finds the first line in the log of a container.
  assert.equal(child.stderr.split("\n")[0], startFailures.other);
  assert.match(child.stderr, /^Error: Missing deck\.json$/m);
  assert.equal(child.stdout, "");
});

test("the examples Docker image includes server and browser imports", async () => {
  const rules = (await readFile("docker/Dockerfile.dockerignore", "utf8")).split(/\r?\n/);
  const entries = [
    "dist/deploy/serve.js",
    "dist/examples/tide-call/client.js",
    "dist/examples/seed-dash/client.js",
  ];
  for (const file of entries.flatMap(staticImports)) {
    // roomClientFiles serves the lobby at the connection module's URL.
    if (file === "dist/src/client/connection.js") continue;
    assert(rules.includes("!" + file), `Add !${file} to docker/Dockerfile.dockerignore`);
  }
});
