import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { type Burrow, game, levels, type Move, seedTotal } from "../examples/burrow/game.ts";
import { runBurrowMatch } from "../examples/burrow/match.ts";
import {
  cameraTarget,
  clips,
  describe,
  drawBurrow,
  edgeTiles,
  focus,
  markerInset,
  markers,
  nextCamera,
  result,
  sheetLayout,
  tile,
} from "../examples/burrow/render.ts";
import { spriteSheet } from "../examples/burrow/sprites.ts";
import { canvas2d } from "../src/client/ui.ts";
import { enterLevel } from "../src/level.ts";
import { readAssetList } from "../src/server/assets.ts";

/** The IHDR bytes and the inflated pixel rows of a PNG. The rows join every IDAT chunk in order. */
function pixels(png: Buffer) {
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  let header: Buffer | undefined;
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") header = body;
    if (type === "IDAT") data.push(body);
    at += 12 + length;
  }
  assert(header, "IHDR chunk");
  return {
    header,
    width: header.readUInt32BE(0),
    height: header.readUInt32BE(4),
    rows: inflateSync(Buffer.concat(data)),
  };
}

test("pixels joins every IDAT chunk", () => {
  const png = spriteSheet();
  const one = pixels(png);
  // Split the single IDAT chunk in two. The CRC values are not checked here.
  const at = png.indexOf("IDAT") - 4;
  const length = png.readUInt32BE(at);
  const body = png.subarray(at + 8, at + 8 + length);
  const chunk = (part: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(part.length, 0);
    head.write("IDAT", 4, "latin1");
    return Buffer.concat([head, part, Buffer.alloc(4)]);
  };
  const half = Math.floor(length / 2);
  const split = Buffer.concat([
    png.subarray(0, at),
    chunk(body.subarray(0, half)),
    chunk(body.subarray(half)),
    png.subarray(at + 12 + length),
  ]);
  assert.deepEqual(pixels(split), one);
});

test("the committed Burrow sprite sheet matches its generator and holds every clip frame", () => {
  const [sheet, ...rest] = readAssetList("examples/burrow");
  assert.deepEqual(rest, []);
  const { frameSize, columns, rows } = sheetLayout;
  assert.deepEqual(sheet, {
    name: "sprites",
    type: "sheet",
    file: "assets/sprites.png",
    frameWidth: frameSize,
    frameHeight: frameSize,
  });
  // Compare the header and pixels, not bytes: another zlib build can compress the same rows differently.
  const committed = pixels(readFileSync("examples/burrow/assets/sprites.png"));
  assert.deepEqual(committed, pixels(spriteSheet()));
  assert.equal(committed.width, columns * frameSize);
  assert.equal(committed.height, Object.keys(rows).length * frameSize);
  // Each clip shows one whole sheet row, in column order.
  const row = (index: number) => Array.from({ length: columns }, (_, column) => index * columns + column);
  assert.deepEqual(
    [...clips.wren, clips.seed].map(clip => clip.frames),
    [row(rows.coral), row(rows.sky), row(rows.seed)],
  );
});

type Call = [string, ...unknown[]];

// Node has no Path2D. A stand-in records the circle that canvas2d builds.
class Path {
  args: number[] = [];
  arc(...args: number[]) {
    this.args = args.slice(0, 3);
  }
}
(globalThis as { Path2D?: unknown }).Path2D ??= Path;

/** A recording 2D context. `depth` counts unmatched save calls. */
function fakeCanvas() {
  const calls: Call[] = [];
  let depth = 0;
  const context = {
    canvas: { width: 256, height: 192 },
    fillStyle: "",
    font: "",
    textAlign: "",
    textBaseline: "",
    save() {
      depth++;
    },
    restore() {
      depth--;
    },
    clearRect: () => calls.push(["clear"]),
    translate: (...args: number[]) => calls.push(["translate", ...args]),
    scale() {},
    fillRect: (...args: number[]) => calls.push(["fill", ...args]),
    fill: (path: Path) => calls.push(["circle", ...path.args, context.fillStyle]),
    fillText: (text: string, _x: number, _y: number, width: number) => calls.push(["text", text, width]),
    drawImage: (_image: unknown, ...args: number[]) => calls.push(["image", ...args]),
  };
  const art = canvas2d({ ...context.canvas, getContext: () => context } as unknown as HTMLCanvasElement);
  return { art, calls, depth: () => depth };
}

// Frame i sits at column i % 4 and row i / 4, like the 64 × 48 sheet.
const sheet = {
  image: {} as CanvasImageSource,
  count: 12,
  frame: (index: number) => ({ x: (index % 4) * 16, y: Math.floor(index / 4) * 16, width: 16, height: 16 }),
};
const canvas = { width: 256, height: 192 };

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

/** The start state with the wrens moved. Other entities stay. */
function placed(spots: Record<number, { x: number; y: number }>, base = game.initial()): Burrow {
  const entities = base.world.entities.map(entity => {
    const spot = entity.kind === "player" ? spots[Number(entity.id.slice("player-".length))] : undefined;
    return spot ? { ...entity, x: spot.x, y: spot.y } : entity;
  });
  return { ...base, world: { ...base.world, entities } };
}

test("the same input trace produces identical game states with or without graphics", () => {
  const { trace } = runBurrowMatch();
  const frames = trace.steps.map(step => step.inputs as (Move | null)[]);
  const plain: Burrow[] = [];
  let state = game.initial();
  for (const frame of frames) {
    state = game.step(state, frame);
    plain.push(state);
  }

  const { art, calls, depth } = fakeCanvas();
  const drawn: Burrow[] = [];
  state = freeze(game.initial());
  frames.forEach((frame, tick) => {
    // Draw both players' views at changing animation times. Frozen state fails on any mutation.
    for (const slot of [0, 1]) {
      const snapshot = { slot, connected: [true, true], state };
      const camera = cameraTarget(snapshot, canvas);
      const before = calls.length;
      drawBurrow(art, sheet, snapshot, { time: tick * 37 + slot * 500, camera });
      assert.equal(depth(), 0, `canvas state after tick ${tick}`);
      // One image per seed in this level and one per wren.
      const seeds = state.world.entities.filter(entity => entity.kind === "seed").length;
      const images = calls.slice(before).filter(call => call[0] === "image").length;
      assert.equal(images, seeds + 2, `images at tick ${tick} for slot ${slot}`);
    }
    state = freeze(game.step(state, freeze(frame)));
    drawn.push(state);
  });
  assert.deepEqual(drawn, plain);
  assert.deepEqual(
    drawn,
    trace.steps.map(step => step.expectedState),
  );
});

const images = (calls: Call[]) => calls.filter(call => call[0] === "image").map(call => call.slice(1, 3));
function draw(state: Burrow, slot: number, time: number, connected = [true, true]) {
  const { art, calls } = fakeCanvas();
  drawBurrow(art, sheet, { slot, connected, state }, { time, camera: { x: 0, y: 0 } });
  return calls;
}

test("wrens draw over the door and seeds and the local wren draws on top on one tile", () => {
  const door = game.initial().world.entities.find(entity => entity.kind === "door");
  assert(door);
  // Both wrens stand on the door tile, the state after a level change.
  const state = placed({ 0: door, 1: door });
  // Source boxes: seeds use row 2, Coral row 0 and Sky row 1. Wren clips run at 6 fps, seeds at 4 fps.
  assert.deepEqual(images(draw(state, 0, 0)), [
    [0, 32],
    [0, 32],
    [0, 32],
    [0, 16],
    [0, 0],
  ]);
  assert.deepEqual(images(draw(state, 1, 0)).slice(3), [
    [0, 0],
    [0, 16],
  ]);
  assert.deepEqual(images(draw(state, 0, 166)).slice(3), [
    [0, 16],
    [0, 0],
  ]);
  assert.deepEqual(images(draw(state, 0, 167)).slice(3), [
    [16, 16],
    [16, 0],
  ]);
  assert.deepEqual(images(draw(state, 0, 250)).slice(0, 1), [[16, 32]]);
  assert.deepEqual(images(draw(state, 0, 667)).slice(3), [
    [0, 16],
    [0, 0],
  ]);

  const calls = draw(state, 0, 0);
  const index = (match: (call: Call) => boolean) => calls.findIndex(match);
  const doorFill = index(call => call[0] === "fill" && call[1] === door.x * tile + 5);
  const firstWren = index(call => call[0] === "image" && call[2] !== 32);
  assert(doorFill > 0 && doorFill < firstWren);
  // The canvas has no scoreboard text. The page shows the scores as HTML text.
  assert.deepEqual(
    calls.filter(call => call[0] === "text"),
    [],
  );
});

test("a wren with a larger y draws last in both players' views", () => {
  const wrens = (calls: Call[]) =>
    images(calls)
      .slice(-2)
      .map(([, row]) => (row === 0 ? "Coral" : "Sky"));
  // Coral one row below Sky, then Sky one row below Coral.
  const coralLower = placed({ 0: { x: 5, y: 5 }, 1: { x: 5, y: 4 } });
  const skyLower = placed({ 0: { x: 5, y: 4 }, 1: { x: 5, y: 5 } });
  for (const slot of [0, 1]) {
    assert.deepEqual(wrens(draw(coralLower, slot, 0)), ["Sky", "Coral"], `slot ${slot}, Coral lower`);
    assert.deepEqual(wrens(draw(skyLower, slot, 0)), ["Coral", "Sky"], `slot ${slot}, Sky lower`);
  }
});

test("without a sprite sheet the wrens and seeds draw as circles in their colors", () => {
  const { art, calls, depth } = fakeCanvas();
  const state = game.initial();
  // At zoom 0.5 the whole level is in view, so no edge markers draw.
  const camera = { x: 0, y: 0, zoom: 0.5 };
  drawBurrow(art, null, { slot: 0, connected: [true, false], state }, { time: 0, camera });
  assert.equal(depth(), 0);
  assert.deepEqual(images(calls), []);
  const circles = calls.filter(call => call[0] === "circle");
  const seeds = state.world.entities.filter(entity => entity.kind === "seed");
  // Seeds first, then Coral. Sky has not joined, so no wren and no marker for Sky.
  assert.deepEqual(
    circles.map(call => call[4]),
    [...seeds.map(() => "#d78132"), "#ff946c"],
  );
  assert.deepEqual(circles.at(-1)?.slice(1, 4), [1 * tile - 4 + 16, 7 * tile + 18, 10]);
});

test("the camera centers the local wren and stops at the level edges in both levels", () => {
  const state = game.initial();
  // Coral starts at (1, 7) and Sky at (11, 7) in a 13 × 9 level of 32-unit tiles. The canvas shows 8 × 6 tiles.
  assert.deepEqual(cameraTarget({ slot: 0, connected: [true, true], state }, canvas), {
    x: 0,
    y: 96,
    zoom: 1,
  });
  assert.deepEqual(cameraTarget({ slot: 1, connected: [true, true], state }, canvas), {
    x: 160,
    y: 96,
    zoom: 1,
  });
  // A wren near the middle is centered: (6.5 × 32 − 128, 4.5 × 32 − 96).
  const middle = placed({ 0: { x: 6, y: 4 } });
  assert.deepEqual(cameraTarget({ slot: 0, connected: [true, true], state: middle }, canvas), {
    x: 80,
    y: 48,
    zoom: 1,
  });

  // The Hollow: both wrens arrive at (6, 7) below its door.
  const carry = [0, 1].map(slot => ({ id: `player-${slot}`, kind: "player", x: 6, y: 7 }));
  const world = enterLevel(levels, "hollow", state.tick, { carry, skipKinds: ["start", "arrival"] });
  const hollow: Burrow = { ...state, world, transitions: 1 };
  assert.deepEqual(cameraTarget({ slot: 1, connected: [true, true], state: hollow }, canvas), {
    x: 80,
    y: 96,
    zoom: 1,
  });
  const corner = placed({ 0: { x: 1, y: 1 } }, hollow);
  assert.deepEqual(cameraTarget({ slot: 0, connected: [true, true], state: corner }, canvas), {
    x: 0,
    y: 0,
    zoom: 1,
  });
  // Unknown level IDs fail with the name.
  const lost = { ...state, world: { ...state.world, level: "cellar" } };
  assert.throws(
    () => cameraTarget({ slot: 0, connected: [true, true], state: lost }, canvas),
    /no level cellar/,
  );
});

test("the camera jumps on the first frame and a level change and eases otherwise", () => {
  const target = { x: 112, y: 96, zoom: 1 };
  const still = { levelChanged: false, elapsed: 120, reduced: false, focus: { x: 240, y: 240 }, canvas };
  assert.deepEqual(nextCamera(undefined, target, still), target);
  const from = { x: 0, y: 96, zoom: 1 };
  assert.deepEqual(nextCamera(from, target, { ...still, levelChanged: true }), target);
  // After one time constant the camera covers 1 − 1/e of the distance.
  const eased = nextCamera(from, target, still);
  assert.equal(eased.y, 96);
  assert(Math.abs(eased.x - 112 * (1 - Math.exp(-1))) < 1e-9);
  assert.deepEqual(nextCamera(from, target, { ...still, elapsed: 0 }), from);
  assert.deepEqual(nextCamera(from, target, { ...still, elapsed: -5 }), from);
  // Within half a canvas pixel the camera settles on the target.
  assert.deepEqual(nextCamera({ x: 111.6, y: 96, zoom: 1 }, target, { ...still, elapsed: 1 }), target);
  // The camera reaches the target after a few seconds of frames.
  let camera = from;
  for (let i = 0; i < 300; i++) camera = nextCamera(camera, target, { ...still, elapsed: 16 });
  assert.deepEqual(camera, target);
});

test("with reduced motion the camera stays still until the wren nears the view edge", () => {
  const state = game.initial();
  const reduced = { levelChanged: false, elapsed: 16, reduced: true, canvas };
  // Coral walks right from (1, 7). The camera starts at x 0.
  let camera = cameraTarget({ slot: 0, connected: [true, true], state }, canvas);
  const seen: number[] = [];
  for (let x = 2; x <= 7; x++) {
    const snapshot = { slot: 0, connected: [true, true], state: placed({ 0: { x, y: 7 } }) };
    camera = nextCamera(camera, cameraTarget(snapshot, canvas), { ...reduced, focus: focus(snapshot) });
    seen.push(camera.x);
  }
  // At x 6 the wren center is 1.5 tiles from the right edge. At x 7 it is nearer, so the view centers it.
  assert.equal(edgeTiles, 1.5);
  assert.deepEqual(seen, [0, 0, 0, 0, 0, 112]);
  // Walking back left, the camera holds until the wren is near the left edge.
  for (const [x, expected] of [
    [6, 112],
    [5, 112],
    [4, 16],
  ] as const) {
    const snapshot = { slot: 0, connected: [true, true], state: placed({ 0: { x, y: 7 } }) };
    camera = nextCamera(camera, cameraTarget(snapshot, canvas), { ...reduced, focus: focus(snapshot) });
    assert.equal(camera.x, expected, `wren at x ${x}`);
  }
  // A level change still jumps at once.
  const target = { x: 80, y: 0, zoom: 1 };
  assert.deepEqual(
    nextCamera(camera, target, { ...reduced, levelChanged: true, focus: { x: 208, y: 48 } }),
    target,
  );
});

test("the text equivalent names each wren, the partner's level and the seeds left", () => {
  const state = game.initial();
  assert.deepEqual(describe({ slot: 0, connected: [true, false], state }), [
    "Coral (you): 0 seeds",
    "Sky: not joined",
    `Seeds left: ${seedTotal}, 3 in The Meadow`,
  ]);
  const scored: Burrow = { ...state, scores: [1, 2], collected: ["meadow/seed-1", "meadow/seed-2", "x"] };
  assert.deepEqual(describe({ slot: 1, connected: [true, true], state: scored }), [
    "Coral: 1 seed, in The Meadow",
    "Sky (you): 2 seeds",
    `Seeds left: ${seedTotal - 3}, 3 in The Meadow`,
  ]);
  assert.equal(result(state, 0), null);
  assert.equal(result({ ...state, winner: 0 }, 0), "You gather the most seeds!");
  assert.equal(result({ ...state, winner: 0 }, 1), "Coral gathers the most seeds.");
  assert.equal(result({ ...state, winner: "draw" }, 1), "A shared harvest!");
});

test("a given name replaces the partner's wren name and no other text", () => {
  const state = game.initial();
  const names = ["Ana", "W".repeat(20)];
  const connected = [true, true];
  const sky = `\u2068${names[1]}\u2069`;
  assert.deepEqual(describe({ slot: 0, connected, state, names }).slice(0, 2), [
    "Coral (you): 0 seeds",
    `${sky}: 0 seeds, in The Meadow`,
  ]);
  assert.equal(describe({ slot: 1, connected, state, names })[0], "\u2068Ana\u2069: 0 seeds, in The Meadow");
  assert.equal(
    describe({ slot: 0, connected, state, names: ["Ana", null] })[1],
    "Sky: 0 seeds, in The Meadow",
  );
  assert.equal(result({ ...state, winner: 1 }, 0, names), `${sky} gathers the most seeds.`);
  assert.equal(result({ ...state, winner: 1 }, 1, names), "You gather the most seeds!");
  assert.equal(result({ ...state, winner: 1 }, 0, ["Ana", null]), "Sky gathers the most seeds.");
  // The canvas gets a width limit, so a long name stays inside it.
  const { art, calls } = fakeCanvas();
  const snapshot = { slot: 0, connected, state: { ...state, winner: 1 }, names };
  drawBurrow(art, sheet, snapshot, { time: 0, camera: { x: 0, y: 0 } });
  assert.deepEqual(calls.at(-1), ["text", `${sky} gathers the most seeds.`, canvas.width - 16]);
});

test("edge markers point to the partner and seeds outside the view", () => {
  const state = game.initial();
  const snapshot = { slot: 0, connected: [true, true], state };
  const camera = cameraTarget(snapshot, canvas);
  // The view shows x 0–256 and y 96–288. Only the seed at (10, 3) and Sky at (11, 7) are outside it.
  assert.deepEqual(markers(snapshot, camera, canvas), [
    { kind: "seed", x: 256 - markerInset, y: 3.5 * tile - 96 },
    { kind: "partner", x: 256 - markerInset, y: 7.5 * tile - 96 },
  ]);
  // A marker clamps to the corner and to the top edge. Items that overlap the view get none.
  assert.deepEqual(markers(snapshot, { x: 200, y: 200 }, canvas), [
    { kind: "seed", x: markerInset, y: markerInset },
    { kind: "seed", x: 10.5 * tile - 200, y: markerInset },
  ]);
  // No marker for a partner who has not joined or for items in view.
  assert.deepEqual(
    markers({ ...snapshot, connected: [true, false] }, camera, canvas).map(marker => marker.kind),
    ["seed"],
  );
  assert.deepEqual(markers(snapshot, { x: 0, y: 0, zoom: 0.5 }, canvas), []);
  // The markers draw in canvas units after the world, as two circles each.
  const { art, calls } = fakeCanvas();
  drawBurrow(art, sheet, snapshot, { time: 0, camera });
  const circles = calls.filter(call => call[0] === "circle");
  assert.deepEqual(
    circles.map(call => call.slice(1)),
    [
      [256 - markerInset, 16, 5, "#1a120c"],
      [256 - markerInset, 16, 3, "#ffde89"],
      [256 - markerInset, 144, 7, "#1a120c"],
      [256 - markerInset, 144, 5, "#82d5ff"],
    ],
  );
});

test("the result banner draws on the canvas as decoration", () => {
  const state = { ...game.initial(), winner: 1 as const };
  const texts = draw(state, 0, 0).filter(call => call[0] === "text");
  assert.deepEqual(texts, [["text", "Sky gathers the most seeds.", canvas.width - 16]]);
});
