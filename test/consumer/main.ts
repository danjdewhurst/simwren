import assert from "node:assert/strict";
import { simulate, playerView, projectInterest } from "simwren";
import {
  isometric,
  observeCanvas,
  bindControls,
  bindLook,
  bindMovement,
  bindTiles,
  canvas2d,
  follow,
  frameAt,
  scoreboard,
  type Box,
  type Clip,
  type Sheet,
  type Tile,
} from "simwren/ui";
import { AssetError, openAssets, type Assets, type SpriteSheet } from "simwren/assets";
import { createAudio, type AudioChannel, type AudioProblem, type GameAudio } from "simwren/audio";
import { connect } from "simwren/client";
import { distanceFields, enterLevel, findRoute, parseLevels, tileAt } from "simwren/level";
import { connectRoom } from "simwren/rooms";
import {
  assetFiles,
  AssetListError,
  createRoomHost,
  roomClientFiles,
  createHost,
  attachRoom,
  attachRooms,
  createLocalSaveStore,
  createPersistentRoomHost,
  createPostgresSaveStore,
  createSqliteSaveStore,
  type SaveStore,
} from "simwren/server";
import {
  createTraceRecorder,
  explore,
  runBots,
  replayTrace,
  inspectTick,
  reviewReplayFix,
} from "simwren/testing";
import { spatial, firstHit, slide, physicsUnit, snap, stepBodies } from "simwren/physics";
import { createRandom } from "simwren/random";
import { anyOf, type CommandOf, command, flag, integer, oneOf, text } from "simwren/input";
import { createCharacter, stepCharacter } from "simwren/character";
import { createPredictor } from "simwren/predict";
import { enablePlugin, type Plugin } from "simwren/plugins";

import { game } from "./game.ts";

const recorder = createTraceRecorder<{ hidden: number }, number>("test", "1", game.initial());
const result = runBots(game, {
  bots: [view => Number(view) + 1, () => null],
  done: state => state.hidden === 1,
  maxTicks: 2,
  onStep: recorder.record,
});
const trace = recorder.snapshot();
assert(result.ok);
assert(replayTrace(game, trace, "1").ok);
assert.equal(
  reviewReplayFix({
    trace,
    expected: [result.state],
    current: { rules: game, revision: "1" },
    proposed: { rules: game, revision: "2", patch: "unchanged" },
    controls: [trace],
  }).report.verified,
  false,
);
assert.deepEqual(inspectTick(trace, 1).expectedState, result.state);
assert.deepEqual(
  projectInterest([{ x: 0, y: 0 }], p => p, { distance: { from: { x: 1, y: 0 }, radius: 0 } }),
  [],
);
assert.deepEqual(simulate(game, [[1, null]]), result.state);
assert.equal(playerView(game, result.state, 0), "0");
for (const helper of [explore, connect, connectRoom, attachRooms, bindControls, canvas2d, scoreboard])
  assert.equal(typeof helper, "function");
assert.equal(typeof attachRoom, "function");
// A loaded sprite sheet works with the animation helpers, and its frames are boxes.
const drawable = (sheet: SpriteSheet): Sheet => sheet;
const source = (sheet: Sheet): Box => sheet.frame(0);
assert.equal(typeof drawable, "function");
assert.equal(typeof source, "function");
const clip: Clip = { frames: [2, 3], fps: 4 };
assert.equal(frameAt(clip, 250), 3);
assert.deepEqual(follow({ x: 5, y: 5 }, { width: 4, height: 4 }, { width: 8, height: 8 }), {
  x: 3,
  y: 3,
  zoom: 1,
});
// A game without assets.json serves an empty asset list. The browser loader types come from simwren/assets.
assert.deepEqual(Object.keys(assetFiles()), ["/simwren-assets.json"]);
assert.equal(new AssetError("missing", "hero", "Missing").code, "missing");
assert.equal(new AssetListError("Invalid", "Fix it.").code, "assets");
assert.equal(new AssetListError("Invalid", "Fix it.").name, "AssetListError");
const loaders: (keyof Assets)[] = ["image", "sheet", "font", "audio", "release"];
const frame: ReturnType<SpriteSheet["frame"]> = { x: 0, y: 0, width: 1, height: 1 };
assert.equal(typeof openAssets, "function");
assert.equal(loaders.length + frame.width, 6);
// The audio player imports in Node. Without Web Audio it reports one problem and stays usable.
const channels: AudioChannel[] = ["music", "effects"];
const members = {
  status: true,
  track: true,
  playing: true,
  muted: true,
  unlock: true,
  music: true,
  effect: true,
  volume: true,
  setVolume: true,
  mute: true,
  stopEffects: true,
  close: true,
} satisfies Record<keyof GameAudio, true>;
const problems: AudioProblem[] = [];
const player = createAudio(
  { audio: () => Promise.reject(new Error("No clip")) },
  { onproblem: problem => problems.push(problem) },
);
assert.deepEqual(Object.keys(player).sort(), Object.keys(members).sort());
assert.equal(player.status, "unavailable");
assert.deepEqual(
  problems.map(problem => problem.code),
  ["unavailable"],
);
assert.equal(player.setVolume(channels[0] as AudioChannel, 0.5), 0.5);
assert.equal(await player.music("theme"), false);
await player.close();
assert.equal(player.status, "closed");
const privateHost = createRoomHost(game, roomClientFiles());
assert.deepEqual(privateHost.rooms.list(), []);
privateHost.rooms.stop();
privateHost.sockets.close();
privateHost.server.close();
// Saves are opt-in. The store is never read before a player arrives.
assert.equal(typeof createPersistentRoomHost, "function");
assert.equal(typeof createSqliteSaveStore, "function");
assert.equal(typeof createPostgresSaveStore, "function");
const store: SaveStore = createLocalSaveStore("never-created");
const savingHost = createRoomHost(
  game,
  {},
  {
    saves: {
      store,
      gameId: "test",
      progress: state => ({ hidden: state.hidden }),
      accepts: (value): value is { hidden: number } =>
        !!value && typeof value === "object" && typeof (value as { hidden?: unknown }).hidden === "number",
      restore: (state, _slot, progress) => ({ ...state, hidden: progress.hidden }),
    },
  },
);
savingHost.rooms.stop();
savingHost.sockets.close();
savingHost.server.close();
const { server, sockets } = createHost(game, {});
sockets.close();
server.close();

const levels = parseLevels([
  {
    format: "simwren-level",
    version: 1,
    id: "a",
    legend: { ".": { name: "floor" } },
    tiles: [".."],
    spawns: [],
  },
]);
const level = levels.get("a");
assert(level && tileAt(level, 1, 0)?.name === "floor");
assert.deepEqual(enterLevel(levels, "a", 0).entities, []);

// The public API does not promise the location or signature of the internal validator.
const internal = "simwren/dist/src/testing/trace.js";
await assert.rejects(import(internal), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });

const nearby = spatial(2);
nearby.put(4, { x: 1, y: 0 });
assert.deepEqual(nearby.radius({ x: 0, y: 0 }, 1), [4]);

const wall = (x: number) => x === 1;
const centre = { x: 0.5, y: 0.5 };
assert.deepEqual(slide(centre, { x: 1, y: 0 }, 0.25, wall), { x: 0.75, y: 0.5 });
assert.deepEqual(firstHit(centre, { x: 1.5, y: 0.5 }, wall), { x: 1, y: 0, t: 0.5 });

const fall = stepBodies([{ x: 0, y: 0, width: 1, height: 1, vx: 0, vy: 0 }], {
  gravity: snap(0.5),
  solids: [{ x: 0, y: 1.25, width: 1, height: 1 }],
});
assert.deepEqual(fall.bodies[0], { x: 0, y: 0.25, width: 1, height: 1, vx: 0, vy: 0 });
assert.equal(fall.touching[0]?.bottom, true);
assert.equal(physicsUnit, 1 / 1024);

const predictor = createPredictor<number, number>({
  tickMs: 50,
  predict: (view, _slot, input) => view + (input ?? 0),
});
predictor.receive({ slot: 0, connected: [true], state: 1, tick: 1, ack: 0 }, 0);
predictor.input(1, 2, 0);
assert.equal(predictor.view(0), 3);
assert.equal(predictor.stats().pending, 1);

// Character movement must work in a game with no renderer installed.
const character = stepCharacter(createCharacter(0, 0, 0), { x: 1, z: 0, jump: false, sprint: true }, [
  { x: 0, z: 0, top: 0, width: 10, depth: 10 },
]);
assert.equal(character.x, 0.28);
assert(character.grounded);

const { createInventory } = await import("simwren/inventory");
const bags = createInventory({
  revision: "v1",
  slots: 1,
  capacity: 1,
  equipment: [],
  items: [{ id: "gem", limit: 1, slot: null }],
  resources: [{ id: "mine", yield: { item: "gem", count: 1 } }],
  recipes: [],
});
const mined = simulate({ ...bags, tickMs: 100 }, [[{ type: "collect", resource: "mine" }]]);
assert.deepEqual(bags.view(bags.restore(mined), 0).bag, [{ item: "gem", count: 1 }]);

const { environmentAt } = await import("simwren/environment");
assert.equal(
  environmentAt(
    { ticksPerDay: 20, daysPerSeason: 2, weatherTicks: 5, seed: 42, westWind: 3, eastWind: -4 },
    40,
  ).season,
  "summer",
);
const { defineWorld, enterWorld, travel } = await import("simwren/world3d");
const { shuttle } = await import("simwren/dynamics3d");
const { spatialMix } = await import("simwren/spatial3d");
const world = defineWorld({
  id: "trail",
  origin: { x: 0, z: 0 },
  heights: [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ],
  spawns: [{ x: 1, z: 1 }],
  placements: [],
  maxSlope: 0.5,
});
const start = enterWorld(world)[0];
assert(start);
const soundSource = travel(world, start, shuttle(0, 0.5, 1, 1, 0), 0);
assert.equal(spatialMix(start, 0, soundSource).pan, 1);

const { parseLevel, compileLevel, importOBJ } = await import("simwren/level3d");
const level3d = parseLevel({
  version: 1,
  name: "Test",
  heights: Array.from({ length: 17 }, () => Array(21).fill(0)),
  assets: [importOBJ("v 0 0 0\nv 1 0 0\nv 0 1 1\nf 1 2 3", "hill", "#55aa77")],
  objects: [{ x: 3, z: 4, asset: "hill" }],
  spawns: [
    { x: 1, z: 1 },
    { x: 2, z: 1 },
  ],
  gems: [{ x: 6, z: 3 }],
});
assert.equal(compileLevel(level3d).placements[0]?.kind, "hill");

const { parseProject, readProject, projectLevel } = await import("simwren/project3d");
assert(level3d.objects[0]);
level3d.objects[0].role = "objective";
level3d.rules = {
  variables: [],
  handlers: [
    { on: { x: 3, z: 4, role: "objective", active: true }, conditions: [], actions: [{ outcome: "win" }] },
  ],
};
const studio = parseProject(level3d);
assert.deepEqual(projectLevel(readProject(JSON.stringify(studio))), level3d);

const { generateLayout } = await import("simwren/layout");
assert(level3d.assets[0]);
assert.equal(
  generateLayout(
    { seed: 7, rooms: 1, plots: 0, paths: "tree", wall: "hill", house: "hill", landmarks: [], budget: 0 },
    [{ ...level3d.assets[0], width: 1, depth: 1 }],
  ).ok,
  true,
);

const { createRpg } = await import("simwren/rpg");
const rpg = createRpg({
  revision: "1",
  attributes: {},
  energy: 0,
  thresholds: [1],
  rewards: { win: 1 },
  skills: {},
  abilities: {},
});
const winnerProgress = rpg.grant(rpg.initial(), "win");
assert.ok(winnerProgress);
assert.equal(rpg.stats(winnerProgress).level, 2);

const { runBalance } = await import("simwren/balance");
const batch = await runBalance(new URL("./game.js", import.meta.url), {
  gameId: "test",
  rulesRevision: "1",
  variants: ["private"],
  strategies: ["a", "b"],
  firstSeed: 0,
  pairs: 1,
  maxTicks: 1,
});
assert.equal(batch.results[0].objectives, 2);
assert.equal(batch.results[0].timeouts, 0);
assert.equal(batch.results[0].seats[0].wins, 2);
assert.deepEqual(batch.results[0].samples[0].trace.steps[0].inputs, [1, null]);

const { createCombat } = await import("simwren/combat");
const arena = createCombat({
  tickMs: 50,
  fighters: [
    {
      center: { x: 0, y: 0, z: 0 },
      half: { x: 1, y: 1, z: 1 },
      layer: 1,
      health: 10,
      weapon: { kind: "hitscan", damage: 1, cooldown: 2, range: 10, mask: 1 },
    },
  ],
});
assert.equal(simulate(arena, [[{ tick: 0, aim: { x: 1, y: 0, z: 0 } }]]).fighters[0]?.readyAt, 2);

const { createMatchmaker } = await import("simwren/matchmaking");
assert.deepEqual(createMatchmaker([]).browse(), []);

const { createFairPlay } = await import("simwren/fair-play");
const monitor = createFairPlay({ maxCommandsPerTick: 1 });
monitor.observe({ tick: 1, validCommands: 2, invalidCommands: 0, distance: 0, acted: false });
assert.equal(monitor.snapshot().evidence[0]?.rule, "command-rate");

const { construction } = await import("simwren/construction");
const yard = construction(3, 2, 1, 2);
const basePart = { kind: "floor", x: 0, y: 0, vertical: false } as const;
const built = yard.preview({ version: 1, parts: [] }, 0, basePart);
assert.deepEqual(yard.restore(built.next).parts, [{ ...basePart, owner: 0 }]);

const { attachSpectators } = await import("simwren/spectators");
assert.equal(typeof attachSpectators, "function");
const { createVehicle } = await import("simwren/vehicles");
const car = createVehicle(
  { kind: "car", seats: 2, acceleration: 10, drag: 1, suspension: 40, traction: 1 },
  { surface: () => 0, exitHeight: () => 0 },
);
const parked = car.initial({ x: 0, y: 0.75, z: 0 });
assert.deepEqual(car.step(parked, [parked], [{ type: "seat", seat: 0 }]).seats, [0, null]);

const { createMatchHost } = await import("simwren/host");
const pool = createMatchHost({
  capacity: 1,
  timeoutMs: 1000,
  launch: () => {
    throw new Error("offline");
  },
});
await pool.drain();
await assert.rejects(pool.allocate("match"), { code: "draining" });

const request = { id: "double", version: "1.0.0", capability: "game.step" } as const;
const double: Plugin<number, number> = {
  manifest: { ...request, api: 1 },
  activate: () => ({ run: value => value * 2 }),
};
const plugin = enablePlugin(request, [double]);
assert.equal(plugin.run(3), 6);
plugin.unload();

const chosen: Tile[] = [];
assert.throws(
  () => bindTiles({} as HTMLCanvasElement, { columns: 0, rows: 9, select: tile => chosen.push(tile) }),
  RangeError,
);

assert.throws(() => {
  const button = {} as HTMLButtonElement;
  const movement = bindMovement({ up: button, down: button, left: button, right: button, deadZone: 1 });
  const { x, y }: { x: number; y: number } = movement.read();
  assert(x <= 1 && y <= 1);
  movement.clear();
  movement.unbind();
}, RangeError);
assert.throws(() => {
  const camera = { look: (_dx: number, _dy: number) => {}, zoom: (_steps: number) => {} };
  const look = bindLook({} as HTMLCanvasElement, camera, { keys: ["KeyQ", "KeyE"], deadZone: 1 });
  look.update(0.016);
  look.clear();
  look.unbind();
}, RangeError);
assert.throws(() => observeCanvas({} as HTMLCanvasElement, () => {}, { maxRatio: 0.5 }), RangeError);

const board = isometric({ x: 32, y: 16 }, 8);
assert.deepEqual(board.tile(board.project({ x: 0.5, y: 0.5 })), { x: 1, y: 1 });

// @ts-expect-error A number-only handler cannot serve a host that also supplies strings.
const _wider: Plugin<number | string, number> = double;
// @ts-expect-error An active handle must retain the same input constraint.
const _widerHandle: { run: (value: number | string) => number } = plugin;

const route = distanceFields(3, 1)([2], () => false);
assert.deepEqual(route(0), { distance: 2, next: 1 });
const path: number[] | null = findRoute(0, { goal: n => n === 2, steps: n => [n + 1], key: n => n });
assert.deepEqual(path, [1, 2]);

const draws = createRandom(1);
assert.equal(draws.integer(6), createRandom(1).integer(6));
assert.equal(createRandom(draws.state).next(), draws.next());

const dash = command({ lane: integer(0, 2), fast: flag(), gear: oneOf("low", "high") });
const party = anyOf("start", command({ guess: text({ max: 24 }) }));
const guess: CommandOf<typeof party> = { guess: "otter" };
assert(party.accepts(guess) && !party.accepts("stop"));
const dashInput: CommandOf<typeof dash> = { lane: 1, fast: true, gear: "low" };
assert(dash.accepts(dashInput));
// @ts-expect-error The shape supplies the literal type.
const _wrongGear: CommandOf<typeof dash> = { lane: 1, fast: true, gear: "reverse" };
