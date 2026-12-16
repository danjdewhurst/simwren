import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { type Burrow, game, type Move } from "../examples/burrow/game.ts";
import { runBurrowMatch } from "../examples/burrow/match.ts";
import { cameraTarget, clips, drawBurrow, hud, tile } from "../examples/burrow/render.ts";
import { columns, frameSize, spriteSheet } from "../examples/burrow/sprites.ts";
import { canvas2d } from "../src/client/ui.ts";
import type { Snapshot } from "../src/game.ts";
import { readAssetList } from "../src/server/assets.ts";

/** The decoded IHDR size and the inflated pixel rows of a PNG with one IDAT chunk. */
function pixels(png: Buffer) {
  const at = png.indexOf("IDAT");
  return {
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    rows: inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4))),
  };
}

test("the committed Burrow sprite sheet matches its generator and holds every clip frame", () => {
  const [sheet, ...rest] = readAssetList("examples/burrow");
  assert.deepEqual(rest, []);
  assert.deepEqual(sheet, {
    name: "sprites",
    type: "sheet",
    file: "assets/sprites.png",
    frameWidth: frameSize,
    frameHeight: frameSize,
  });
  // Compare pixels, not bytes: another zlib build can compress the same rows differently.
  const committed = pixels(readFileSync("examples/burrow/assets/sprites.png"));
  assert.deepEqual(committed, pixels(spriteSheet()));
  assert.equal(committed.width, columns * frameSize);
  const count = (committed.width / frameSize) * (committed.height / frameSize);
  for (const clip of [...clips.wren, clips.seed]) assert(clip.frames.every(index => index < count));
});

type Call = [string, ...unknown[]];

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
    fillText: (text: string) => calls.push(["text", text]),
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

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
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
      const camera = cameraTarget(snapshot, { width: 256, height: 192 });
      drawBurrow(art, sheet, snapshot, { time: tick * 37 + slot * 500, camera });
      assert.equal(depth(), 0, `canvas state after tick ${tick}`);
    }
    state = freeze(game.step(state, freeze(frame)));
    drawn.push(state);
  });
  assert.deepEqual(drawn, plain);
  assert.deepEqual(
    drawn,
    trace.steps.map(step => step.expectedState),
  );
  assert(calls.filter(call => call[0] === "image").length > frames.length * 2);
});

test("wrens draw over the door and seeds, lower rows first and the local wren on top", () => {
  const start = game.initial();
  const door = start.world.entities.find(entity => entity.kind === "door");
  assert(door);
  // Both wrens stand on the door tile, the state after a level change.
  const entities = start.world.entities.map(entity =>
    entity.kind === "player" ? { ...entity, x: door.x, y: door.y } : entity,
  );
  const state: Burrow = { ...start, world: { ...start.world, entities } };
  const draw = (slot: number, time: number) => {
    const { art, calls } = fakeCanvas();
    const snapshot: Snapshot<Burrow> = { slot, connected: [true, true], state };
    drawBurrow(art, sheet, snapshot, { time, camera: { x: 0, y: -hud } });
    return calls;
  };
  const images = (calls: Call[]) => calls.filter(call => call[0] === "image").map(call => call.slice(1, 3));
  // Source boxes: seeds use row 2, Coral row 0 and Sky row 1. Wren clips run at 6 fps, seeds at 4 fps.
  assert.deepEqual(images(draw(0, 0)), [
    [0, 32],
    [0, 32],
    [0, 32],
    [0, 16],
    [0, 0],
  ]);
  assert.deepEqual(images(draw(1, 0)).slice(3), [
    [0, 0],
    [0, 16],
  ]);
  assert.deepEqual(images(draw(0, 166)).slice(3), [
    [0, 16],
    [0, 0],
  ]);
  assert.deepEqual(images(draw(0, 167)).slice(3), [
    [16, 16],
    [16, 0],
  ]);
  assert.deepEqual(images(draw(0, 250)).slice(0, 1), [[16, 32]]);
  assert.deepEqual(images(draw(0, 667)).slice(3), [
    [0, 16],
    [0, 0],
  ]);

  const calls = draw(0, 0);
  const index = (match: (call: Call) => boolean) => calls.findIndex(match);
  const doorFill = index(call => call[0] === "fill" && call[1] === door.x * tile + 5);
  const firstWren = index(call => call[0] === "image" && call[2] !== 32);
  const scoreboard = index(call => call[0] === "text");
  assert(doorFill > 0 && doorFill < firstWren && firstWren < scoreboard);
  assert.deepEqual(
    calls.filter(call => call[0] === "text"),
    [
      ["text", "Coral (you) 0"],
      ["text", "Sky 0"],
    ],
  );
});

test("the camera centers the local wren below the scoreboard and stops at the level edges", () => {
  const state = game.initial();
  const view = { width: 256, height: 192 };
  // Coral starts at (1, 7) and Sky at (11, 7) in a 13 × 9 level of 32-unit tiles.
  assert.deepEqual(cameraTarget({ slot: 0, connected: [true, true], state }, view), { x: 0, y: 96, zoom: 1 });
  assert.deepEqual(cameraTarget({ slot: 1, connected: [true, true], state }, view), {
    x: 160,
    y: 96,
    zoom: 1,
  });
});
