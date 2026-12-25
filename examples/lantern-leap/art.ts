import type { Course } from "./levels.ts";

export type Context = CanvasRenderingContext2D;
const round = Math.PI * 2;
export const tile = 16;

/** The colours of one level, from the sky down to the sea. */
export type Look = {
  sky: readonly string[];
  light: string;
  far: string;
  middle: string;
  close: string;
  window: string;
  moss: string;
  mossLight: string;
  rock: string;
  rockLight: string;
  rockDark: string;
  sea: string;
  deep: string;
  foam: string;
  stars: number;
};
const looks: readonly Look[] = [
  {
    sky: ["#2b2a63", "#6a4a93", "#d9708a", "#ffb978"],
    light: "#ffe2a8",
    far: "#a25f92",
    middle: "#744a83",
    close: "#4d376f",
    window: "#ffd98a",
    moss: "#4fb58a",
    mossLight: "#9be3a4",
    rock: "#4a3d6b",
    rockLight: "#64538a",
    rockDark: "#352b52",
    sea: "#e58a86",
    deep: "#35346b",
    foam: "#ffe0c0",
    stars: 0.35,
  },
  {
    sky: ["#0d1538", "#1d2f63", "#33558a", "#6f9fb5"],
    light: "#eaf4ff",
    far: "#3d6390",
    middle: "#2b4878",
    close: "#1d335d",
    window: "#ffcf7a",
    moss: "#3fa7a0",
    mossLight: "#93e6cf",
    rock: "#33406f",
    rockLight: "#4b5d92",
    rockDark: "#232c52",
    sea: "#5f9db4",
    deep: "#14234c",
    foam: "#d6f4f2",
    stars: 1,
  },
  {
    sky: ["#120d2e", "#2b1b56", "#5a2f7c", "#a8508c"],
    light: "#ffd9ec",
    far: "#663a83",
    middle: "#482a6c",
    close: "#301d52",
    window: "#ffd27d",
    moss: "#7a6fd0",
    mossLight: "#c3b4ff",
    rock: "#3d2f63",
    rockLight: "#574688",
    rockDark: "#291f47",
    sea: "#a4588f",
    deep: "#1c1440",
    foam: "#ffd7ee",
    stars: 0.8,
  },
];
export const lookOf = (level: number) => looks[level % looks.length] as Look;

/** A fixed number from 0 to 1 for a place, so stones and plants never move. */
export function chance(x: number, y: number, seed = 0) {
  let value = Math.imul(x + 101, 374761393) ^ Math.imul(y + 57, 668265263) ^ Math.imul(seed + 7, 974634777);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 2 ** 32;
}
export function layer(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width));
  canvas.height = Math.max(1, Math.ceil(height));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Lantern Leap requires a 2D canvas");
  return { canvas, ctx };
}
function shape(ctx: Context, color: string, points: readonly (readonly [number, number])[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.fill();
}
function oval(ctx: Context, color: string, x: number, y: number, width: number, height = width, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, width, height, turn, 0, round);
  ctx.fill();
}
function pill(
  ctx: Context,
  color: string,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fill();
}

const glows = new Map<string, HTMLCanvasElement>();
/** A soft light. It adds to the picture, so it also lights the rock around it. */
export function glow(ctx: Context, x: number, y: number, radius: number, color: string, strength: number) {
  let sprite = glows.get(color);
  if (!sprite) {
    const { canvas, ctx: paint } = layer(128, 128);
    const light = paint.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [stop, alpha] of [
      [0, "ff"],
      [0.25, "80"],
      [0.55, "2c"],
      [1, "00"],
    ] as const)
      light.addColorStop(stop, color + alpha);
    paint.fillStyle = light;
    paint.fillRect(0, 0, 128, 128);
    sprite = canvas;
    glows.set(color, sprite);
  }
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.globalAlpha = strength;
  ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  ctx.restore();
}

/** The sky with the stars and the sun or moon. It does not move, so one picture is enough for a level. */
export function paintSky(ctx: Context, look: Look, width: number, height: number, horizon: number) {
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  look.sky.forEach((color, i) => {
    sky.addColorStop(i / (look.sky.length - 1), color);
  });
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  const unit = Math.min(width, height);
  for (let i = 0; i < 110; i++) {
    const y = chance(i, 2) * horizon * 0.62;
    ctx.globalAlpha = look.stars * (1 - y / horizon) * (0.35 + chance(i, 3) * 0.65);
    oval(ctx, "#ffffff", chance(i, 1) * width, y, unit * (0.0011 + chance(i, 4) * 0.0017));
  }
  ctx.globalAlpha = 1;
  const [x, y, radius] = [width * 0.7, horizon * 0.42, unit * 0.075];
  glow(ctx, x, y, radius * 5, look.light, 0.5);
  oval(ctx, look.light, x, y, radius);
  ctx.globalAlpha = 0.1;
  oval(ctx, look.sky[1] ?? "", x - radius * 0.3, y - radius * 0.2, radius * 0.22);
  oval(ctx, look.sky[1] ?? "", x + radius * 0.35, y + radius * 0.3, radius * 0.3);
  oval(ctx, look.sky[1] ?? "", x + radius * 0.2, y - radius * 0.45, radius * 0.13);
  ctx.globalAlpha = 1;
}

/** Width of a strip of hills in world units. The strips repeat. */
export const stripWidth = 640;
export const stripHeight = 150;
const wave = (x: number, parts: readonly [turns: number, size: number, shift: number][]) =>
  parts.reduce(
    (sum, [turns, size, shift]) => sum + Math.sin((x / stripWidth) * round * turns + shift) * size,
    0,
  );

/** One strip of the land behind the level: 0 far mountains, 1 a village on hills, 2 trees. */
export function paintStrip(ctx: Context, look: Look, depth: number) {
  const base = stripHeight;
  const fill = (color: string, top: (x: number) => number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, base);
    for (let x = 0; x <= stripWidth; x += 2) ctx.lineTo(x, top(x));
    ctx.lineTo(stripWidth, base);
    ctx.fill();
  };
  if (depth === 0) {
    // Sharp peaks from a folded wave.
    fill(look.far, x => {
      const fold = (turns: number, shift: number) =>
        Math.abs((((x / stripWidth) * turns + shift) % 1) - 0.5) * 2;
      return base - 38 - fold(5, 0.1) * 44 - fold(3, 0.65) * 30 - wave(x, [[13, 2.5, 1]]);
    });
    return;
  }
  if (depth === 1) {
    const top = (x: number) =>
      base -
      42 +
      wave(x, [
        [2, 13, 0.5],
        [5, 6, 2],
        [9, 2, 1],
      ]);
    fill(look.middle, top);
    for (let i = 0; i < 26; i++) {
      const x = 20 + ((i * 24.4 + chance(i, 20) * 13) % (stripWidth - 40));
      const [width, height] = [8 + chance(i, 21) * 6, 7 + chance(i, 22) * 9];
      const y = top(x + width / 2) + 3;
      if (chance(i, 25) < 0.3) continue;
      ctx.fillStyle = look.middle;
      ctx.fillRect(x, y - height, width, height);
      shape(ctx, look.middle, [
        [x - 2, y - height],
        [x + width / 2, y - height - 6],
        [x + width + 2, y - height],
      ]);
      ctx.fillStyle = look.window;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x + 2, y - height + 2.5, 2, 2.6);
      if (chance(i, 23) > 0.4) ctx.fillRect(x + width - 4, y - height + 2.5, 2, 2.6);
      ctx.globalAlpha = 1;
    }
    // A distant lighthouse shows where the way leads.
    const x = 480;
    const y = top(x) + 4;
    shape(ctx, look.middle, [
      [x - 6, y],
      [x - 3.5, y - 46],
      [x + 3.5, y - 46],
      [x + 6, y],
    ]);
    pill(ctx, look.window, x - 3, y - 53, 6, 6, 1);
    shape(ctx, look.middle, [
      [x - 5, y - 53],
      [x, y - 60],
      [x + 5, y - 53],
    ]);
    glow(ctx, x, y - 50, 26, "#ffc66b", 0.7);
    return;
  }
  const top = (x: number) =>
    base -
    16 +
    wave(x, [
      [3, 6, 0],
      [7, 3, 1],
    ]);
  fill(look.close, top);
  for (let i = 0; i < 54; i++) {
    const x = 14 + ((i * 11.9 + chance(i, 30) * 9) % (stripWidth - 28));
    if (Math.sin((x / stripWidth) * round * 3) < -0.55) continue;
    const height = 20 + chance(i, 31) * 30;
    const y = top(x) + 3;
    for (const [from, half] of [
      [0.12, 0.27],
      [0.38, 0.21],
      [0.62, 0.15],
    ] as const)
      shape(ctx, look.close, [
        [x - height * half, y - height * from],
        [x, y - height * (from + 0.42)],
        [x + height * half, y - height * from],
      ]);
    ctx.fillRect(x - 1, y - height * 0.2, 2, height * 0.2);
  }
}

const isRock = (rows: readonly string[], x: number, y: number) => {
  // The rock goes on below the level and past both ends.
  const row = rows[Math.min(y, rows.length - 1)] ?? "";
  return row[Math.max(0, Math.min(row.length - 1, x))] === "#";
};

function paintRock(ctx: Context, look: Look, rows: readonly string[], x: number, y: number) {
  const [left, top] = [x * tile, y * tile];
  const open = {
    up: !isRock(rows, x, y - 1),
    left: !isRock(rows, x - 1, y),
    right: !isRock(rows, x + 1, y),
  };
  const corner = (side: boolean) => (open.up && side ? 5 : 0);
  ctx.fillStyle = look.rock;
  ctx.beginPath();
  ctx.roundRect(left, top, tile, tile, [corner(open.left), corner(open.right), 0, 0]);
  ctx.fill();
  // Large stones in the wall. Each second row moves by half a stone.
  const half = y % 2 ? tile / 2 : 0;
  const stone = chance(x, y);
  if (stone < 0.42)
    pill(
      ctx,
      stone < 0.21 ? look.rockLight : look.rockDark,
      left + (half ? 5 : 2),
      top + 4,
      9 - stone * 5,
      6.5,
      2.4,
    );
  if (chance(x, y, 5) < 0.3) oval(ctx, look.rockDark, left + 12, top + 13, 1.5, 1);
  ctx.fillStyle = look.rockDark;
  if (open.right) ctx.fillRect(left + tile - 2.5, top + (open.up ? 5 : 0), 2.5, tile - (open.up ? 5 : 0));
  ctx.fillStyle = look.rockLight;
  if (open.left) ctx.fillRect(left, top + (open.up ? 5 : 0), 2, tile - (open.up ? 5 : 0));
  if (!open.up) return;
  // Moss hangs over the edge.
  ctx.fillStyle = look.moss;
  ctx.beginPath();
  ctx.roundRect(left - (open.left ? 1 : 0), top, tile + (open.left ? 1 : 0) + (open.right ? 1 : 0), 5, [
    corner(open.left) && 4,
    corner(open.right) && 4,
    0,
    0,
  ]);
  ctx.fill();
  for (let i = 0; i < 4; i++)
    oval(ctx, look.moss, left + 2 + i * 4, top + 5, 2.1, 1.5 + chance(x * 4 + i, y) * 3);
  pill(
    ctx,
    look.mossLight,
    left + corner(open.left) * 0.4,
    top,
    tile - corner(open.left) * 0.4 - corner(open.right) * 0.4,
    1.8,
    1,
  );
}

/** Small plants on the moss. They have no edge that looks like a danger. */
function paintPlants(ctx: Context, look: Look, x: number, y: number) {
  const bottom = y * tile;
  const pick = chance(x, y, 9);
  const left = x * tile + 3 + chance(x, y, 10) * 8;
  if (pick < 0.42) {
    ctx.strokeStyle = pick < 0.2 ? look.mossLight : look.moss;
    ctx.lineWidth = 1.2;
    ctx.lineCap = "round";
    for (const lean of [-2.4, 0, 2.4]) {
      ctx.beginPath();
      ctx.moveTo(left + lean * 0.5, bottom);
      ctx.quadraticCurveTo(
        left + lean * 0.6,
        bottom - 3,
        left + lean * 1.3,
        bottom - 4 - chance(x, y, 11) * 2.5,
      );
      ctx.stroke();
    }
  } else if (pick < 0.56) {
    ctx.fillStyle = look.moss;
    ctx.fillRect(left - 0.5, bottom - 5, 1, 5);
    const petal = chance(x, y, 12) < 0.5 ? "#ffb0c4" : "#d8ccff";
    for (let i = 0; i < 5; i++)
      oval(
        ctx,
        petal,
        left + Math.cos((i / 5) * round) * 1.7,
        bottom - 6 + Math.sin((i / 5) * round) * 1.7,
        1.2,
      );
    oval(ctx, "#fff7da", left, bottom - 6, 1);
  }
}

function paintPlank(ctx: Context, rows: readonly string[], x: number, y: number) {
  const [left, top] = [x * tile, y * tile];
  const start = rows[y]?.[x - 1] !== "=";
  const end = rows[y]?.[x + 1] !== "=";
  pill(ctx, "#6b4532", left, top + 3, tile, 3.5, start || end ? 1 : 0);
  pill(ctx, "#c98d58", left + 0.4, top, tile - 0.8, 4.4, 1.2);
  pill(ctx, "#edbd83", left + 0.8, top, tile - 1.6, 1.4, 0.7);
  ctx.fillStyle = "#6b4532";
  if (start) ctx.fillRect(left + 2.4, top + 1.6, 1.2, 1.2);
  if (end) ctx.fillRect(left + tile - 3.6, top + 1.6, 1.2, 1.2);
  // Two ropes hold each plank from above, so it does not look like rock.
  if (!start && !end) return;
  const at = start ? left + 3 : left + tile - 3;
  const rope = ctx.createLinearGradient(0, top - 22, 0, top);
  rope.addColorStop(0, "#e9cfa000");
  rope.addColorStop(1, "#e9cfa0c0");
  ctx.fillStyle = rope;
  ctx.fillRect(at - 0.5, top - 22, 1, 22);
}

function paintThorns(ctx: Context, x: number, y: number) {
  const [left, bottom] = [x * tile, (y + 1) * tile];
  oval(ctx, "#5d1238", left + 8, bottom - 0.5, 8, 2.6);
  for (const [at, height, lean] of [
    [2.6, 8, -1.8],
    [13.4, 8.5, 1.8],
    [5.4, 12, -0.8],
    [10.8, 11.5, 0.9],
    [8, 14, 0.2],
  ] as const) {
    shape(ctx, "#8c1d4c", [
      [left + at - 2.7, bottom],
      [left + at + lean, bottom - height],
      [left + at + 2.7, bottom],
    ]);
    shape(ctx, "#e8436f", [
      [left + at - 2, bottom],
      [left + at + lean, bottom - height],
      [left + at + 0.6, bottom],
    ]);
    shape(ctx, "#ffe3ea", [
      [left + at + lean * 0.68 - 0.8, bottom - height * 0.7],
      [left + at + lean, bottom - height],
      [left + at + lean * 0.68 + 0.8, bottom - height * 0.7],
    ]);
  }
}

/** Rows of rock below the level, for a tall screen. */
export const deepRows = 6;

/** Paint the still parts of some columns. The caller moves the origin to the first column. */
export function paintGround(ctx: Context, look: Look, { rows }: Course, from: number, to: number) {
  for (let y = 0; y < rows.length + deepRows; y++)
    for (let x = from; x < to; x++) {
      const kind = rows[y]?.[x];
      if (isRock(rows, x, y)) paintRock(ctx, look, rows, x, y);
      else if (kind === "=") paintPlank(ctx, rows, x, y);
      else if (kind === "^") paintThorns(ctx, x, y);
      if (isRock(rows, x, y) && kind && ".o".includes(rows[y - 1]?.[x] ?? "#")) paintPlants(ctx, look, x, y);
    }
}

/** The sea in front of the rock. */
export function paintSea(
  ctx: Context,
  look: Look,
  left: number,
  right: number,
  top: number,
  bottom: number,
  time: number,
) {
  const crest = (x: number, shift: number) =>
    Math.sin(x / 17 + time * 1.3 + shift) * 1.3 + Math.sin(x / 7 - time) * 0.6;
  const water = ctx.createLinearGradient(0, top, 0, top + 70);
  water.addColorStop(0, `${look.sea}c8`);
  water.addColorStop(0.35, `${look.deep}e6`);
  water.addColorStop(1, look.deep);
  ctx.fillStyle = water;
  ctx.beginPath();
  ctx.moveTo(left, bottom);
  for (let x = left; x <= right + 4; x += 4) ctx.lineTo(x, top + crest(x, 0));
  ctx.lineTo(right + 4, bottom);
  ctx.fill();
  ctx.strokeStyle = look.foam;
  ctx.lineWidth = 1.1;
  ctx.globalAlpha = 0.75;
  ctx.beginPath();
  for (let x = left; x <= right + 4; x += 4) ctx.lineTo(x, top + crest(x, 0));
  ctx.stroke();
  ctx.globalAlpha = 0.3;
  for (let i = Math.floor(left / 23); i * 23 < right; i++) {
    const width = 5 + chance(i, 40) * 9;
    const y = top + 5 + chance(i, 41) * 16;
    ctx.fillStyle = look.foam;
    ctx.fillRect(i * 23 + Math.sin(time * 0.7 + i) * 4, y, width, 0.8);
  }
  ctx.globalAlpha = 1;
}

export function paintMushroom(ctx: Context, x: number, bottom: number, width: number, squash: number) {
  ctx.save();
  ctx.translate(x + width / 2, bottom);
  ctx.scale(1 + squash * 0.14, 1 - squash * 0.34);
  pill(ctx, "#e9d3b4", -width * 0.2, -9, width * 0.4, 9, 3);
  pill(ctx, "#c7a683", width * 0.06, -9, width * 0.14, 9, 3);
  ctx.beginPath();
  ctx.ellipse(0, -7, width / 2 + 1, 9, 0, Math.PI, 0);
  ctx.quadraticCurveTo(0, -3.4, -width / 2 - 1, -7);
  ctx.fillStyle = "#f0585a";
  ctx.fill();
  ctx.save();
  ctx.clip();
  oval(ctx, "#ff8d7c", -width * 0.12, -14.5, width * 0.36, 3);
  for (const [at, size] of [
    [-0.33, 2],
    [-0.06, 2.8],
    [0.24, 2.2],
    [0.42, 1.5],
  ] as const)
    oval(ctx, "#fff3e2", at * width, -10.5 - Math.cos(at * 3) * 1.5, size * 1.15, size);
  ctx.restore();
  ctx.restore();
}

const flame = "#ffc45e";

/** A lantern on a post. `lit` goes from 0 to 1. */
export function paintLantern(ctx: Context, x: number, bottom: number, lit: number, time: number) {
  const middle = x + 8;
  const flicker = 1 + Math.sin(time * 7 + x) * 0.04 + Math.sin(time * 11.3) * 0.03;
  if (lit) glow(ctx, middle, bottom - 21, 58 * lit * flicker, "#ffb347", 0.75 * lit);
  pill(ctx, "#2a2140", middle - 1.3, bottom - 17, 2.6, 17, 1);
  pill(ctx, "#2a2140", middle - 4, bottom - 2.4, 8, 2.4, 1);
  pill(ctx, "#2a2140", middle - 4.6, bottom - 18.4, 9.2, 2, 1);
  pill(ctx, lit ? "#fff0bd" : "#5b5a7d", middle - 3.6, bottom - 26, 7.2, 8, 1.6);
  if (lit) {
    oval(ctx, flame, middle, bottom - 21.6, 2.4 * flicker, 3.2 * flicker);
    oval(ctx, "#ffffff", middle, bottom - 21, 1.1, 1.7);
  } else oval(ctx, "#8584a8", middle - 1.4, bottom - 23.5, 0.8, 1.8);
  shape(ctx, "#2a2140", [
    [middle - 5.4, bottom - 25.6],
    [middle - 2, bottom - 30],
    [middle + 2, bottom - 30],
    [middle + 5.4, bottom - 25.6],
  ]);
  ctx.strokeStyle = "#2a2140";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(middle, bottom - 31, 1.8, 0, round);
  ctx.stroke();
}

/** The great lantern at the end of a level. A small flame always burns, so it shows as the goal. */
export function paintGreatLantern(ctx: Context, x: number, bottom: number, lit: number, time: number) {
  const middle = x + 8;
  const lamp = bottom - 44;
  if (lit) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.translate(middle, lamp);
    ctx.rotate(time * 0.25);
    for (let i = 0; i < 8; i++) {
      ctx.rotate(round / 8);
      const ray = ctx.createLinearGradient(0, 0, 150 * lit, 0);
      ray.addColorStop(0, "#ffd98a66");
      ray.addColorStop(1, "#ffd98a00");
      ctx.fillStyle = ray;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(150 * lit, -17);
      ctx.lineTo(150 * lit, 17);
      ctx.fill();
    }
    ctx.restore();
  }
  glow(ctx, middle, lamp, 40 + 90 * lit, "#ffb347", 0.4 + 0.5 * lit);
  // A stone foot with steps.
  pill(ctx, "#3a3058", middle - 15, bottom - 5, 30, 5, 1.5);
  pill(ctx, "#544780", middle - 15, bottom - 5, 30, 1.6, 0.8);
  pill(ctx, "#3a3058", middle - 11, bottom - 10, 22, 6, 1.5);
  pill(ctx, "#544780", middle - 11, bottom - 10, 22, 1.6, 0.8);
  shape(ctx, "#4b3f74", [
    [middle - 7, bottom - 9],
    [middle - 4.6, bottom - 31],
    [middle + 4.6, bottom - 31],
    [middle + 7, bottom - 9],
  ]);
  shape(ctx, "#6a5b9c", [
    [middle - 7, bottom - 9],
    [middle - 4.6, bottom - 31],
    [middle - 1.6, bottom - 31],
    [middle - 3, bottom - 9],
  ]);
  pill(ctx, "#d9a441", middle - 11, bottom - 34, 22, 3.4, 1.4);
  pill(ctx, lit ? "#fff3c8" : "#6d6796", middle - 8, bottom - 54, 16, 20, 3);
  const size = 0.45 + lit * 0.75 + Math.sin(time * 8) * 0.05;
  oval(ctx, flame, middle, lamp + 2, 4.6 * size, 7.4 * size);
  oval(ctx, "#ffffff", middle, lamp + 3.5, 2.1 * size, 4 * size);
  ctx.fillStyle = "#d9a441";
  for (const at of [-8, -0.7, 6.6]) ctx.fillRect(middle + at, bottom - 54, 1.4, 20);
  pill(ctx, "#d9a441", middle - 10, bottom - 56.5, 20, 3.2, 1.4);
  shape(ctx, "#b5552f", [
    [middle - 11, bottom - 56],
    [middle, bottom - 68],
    [middle + 11, bottom - 56],
  ]);
  shape(ctx, "#dc7a43", [
    [middle - 11, bottom - 56],
    [middle, bottom - 68],
    [middle - 1.5, bottom - 56],
  ]);
  oval(ctx, "#ffd98a", middle, bottom - 69, 1.9);
}

export function paintSpark(ctx: Context, x: number, y: number, time: number, size = 1) {
  const pulse = size * (1 + Math.sin(time * 4 + x * 0.05) * 0.1);
  glow(ctx, x, y, 15 * pulse, "#ffe27a", 0.55);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(pulse, pulse);
  const star = (radius: number, color: string) => {
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const [a, b] = [(i * round) / 4, ((i + 0.5) * round) / 4];
      ctx.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
      ctx.lineTo(Math.cos(b) * radius * 0.42, Math.sin(b) * radius * 0.42);
    }
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  star(6.4, "#d9822b");
  star(5.4, "#ffd84f");
  star(2.6, "#fffbe0");
  ctx.restore();
}

/** A beetle with thorns on its back. The box in the rules starts at `x` and `y`. */
export function paintWalker(ctx: Context, x: number, y: number, facing: number, time: number) {
  ctx.save();
  ctx.translate(x + 7, y + 11);
  ctx.scale(facing, 1);
  const step = Math.sin(time * 11 + x * 0.02);
  for (const [at, turn] of [
    [-4, 1],
    [0, -1],
    [4, 1],
  ] as const)
    pill(ctx, "#2a1030", at - 1.2 + step * turn, -3, 2.4, 3, 1);
  ctx.translate(0, Math.abs(step) * -0.5);
  for (const [at, lean] of [
    [-6, -3.4],
    [-2.6, -1.4],
    [1, 0.4],
    [4, 2],
  ] as const) {
    shape(ctx, "#ff5f86", [
      [at - 2.4, -7.5],
      [at + lean, -15],
      [at + 2.6, -7.5],
    ]);
    shape(ctx, "#ffd9e2", [
      [at + lean * 0.7 - 0.7, -12.6],
      [at + lean, -15],
      [at + lean * 0.7 + 0.8, -12.6],
    ]);
  }
  ctx.fillStyle = "#7c2456";
  ctx.beginPath();
  ctx.ellipse(-0.5, -2.5, 8, 8, 0, Math.PI, 0);
  ctx.fill();
  oval(ctx, "#a5376f", -2, -7.6, 3.6, 1.6, -0.3);
  oval(ctx, "#491538", 6, -4.6, 3.6, 3.4);
  oval(ctx, "#fff6d6", 7, -5.4, 1.6);
  oval(ctx, "#1c0a18", 7.5, -5.2, 0.8);
  ctx.strokeStyle = "#1c0a18";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(4.6, -8);
  ctx.lineTo(8.6, -6.7);
  ctx.stroke();
  ctx.restore();
}

export type Pose = {
  facing: number;
  /** The phase of the step in radians. */
  stride: number;
  /** From 0 at rest to 1 at full speed. */
  speed: number;
  /** Vertical speed in units per tick. Up is negative. */
  vy: number;
  air: boolean;
  /** From 1 at a landing to 0. */
  land: number;
  time: number;
  /** From 0 to 1 after a fall. */
  alpha: number;
};
/** The names and the colours of both runners. A different shape of the ears and tail also tells them apart. */
export const runners = [
  { name: "Ember", body: "#ff8a3d", dark: "#c9521f", pale: "#fff0d8", scarf: "#38c6c0" },
  { name: "Brook", body: "#4fb4ff", dark: "#1f6fc4", pale: "#e6f7ff", scarf: "#ffcf4a" },
] as const;

/** A small fox or bear with a scarf. `x` is the middle of the feet. */
export function paintRunner(ctx: Context, slot: number, x: number, bottom: number, pose: Pose) {
  const look = runners[slot] ?? runners[0];
  const { air, vy, land, stride, speed, time } = pose;
  const stretch = air ? Math.min(0.2, Math.abs(vy) * 0.017) : 0;
  const breath = !air && !speed ? Math.sin(time * 3) * 0.018 : 0;
  const tall = 1 + stretch - land * 0.26 + breath;
  ctx.save();
  ctx.globalAlpha = pose.alpha;
  ctx.translate(x, bottom);
  ctx.scale(pose.facing, 1);
  // Feet stay on the ground while the body changes its shape.
  for (const side of [-1, 1]) {
    const swing = air
      ? vy < 0
        ? -1.4 * side
        : 2.2 * side
      : Math.sin(stride + (side > 0 ? Math.PI : 0)) * 3.6 * speed;
    const lift = air ? 2 : Math.max(0, Math.cos(stride + (side > 0 ? Math.PI : 0))) * 2.4 * speed;
    oval(ctx, look.dark, side * 2.6 + swing, -1.5 - lift, 2.5, 1.7);
  }
  const bob = air ? 0 : Math.abs(Math.sin(stride)) * -1.3 * speed;
  ctx.translate(0, -2 + bob);
  ctx.rotate(speed * 0.1);
  ctx.scale(1 / tall, tall);
  const sway = Math.sin(time * 5 + stride * 0.5) * 0.12 + (air ? vy * 0.05 : 0);
  if (slot === 0) {
    ctx.save();
    ctx.translate(-4.5, -4);
    ctx.rotate(0.5 - sway);
    oval(ctx, look.body, -5, -1, 5.6, 3);
    oval(ctx, look.pale, -8.8, -1, 2.3, 1.9);
    ctx.restore();
  } else oval(ctx, look.pale, -6.4, -4, 2.2);
  // The ends of the scarf show the speed.
  ctx.save();
  ctx.translate(-4, -7.5);
  ctx.rotate(0.25 - speed * 0.3 - sway);
  pill(ctx, look.scarf, -8, -1.2, 8, 2.6, 1.2);
  ctx.restore();
  for (const [at, turn] of [
    [-3.6, -0.18],
    [3, 0.18],
  ] as const) {
    if (slot === 0) {
      shape(ctx, look.dark, [
        [at - 2.6, -14],
        [at + turn * 6, -21.5],
        [at + 2.8, -14],
      ]);
      shape(ctx, look.pale, [
        [at - 1, -15],
        [at + turn * 5, -18.6],
        [at + 1.4, -15],
      ]);
    } else {
      oval(ctx, look.dark, at * 1.25, -16.4, 2.9);
      oval(ctx, look.pale, at * 1.25 + 0.2, -16, 1.5);
    }
  }
  pill(ctx, look.body, -6.6, -17, 13.2, 17, 6.2);
  oval(ctx, look.pale, 1.8, -3.6, 3.8, 3.4);
  pill(ctx, look.scarf, -6.6, -8.6, 13.4, 2.8, 1.4);
  oval(ctx, look.pale, 3, -10.6, 3.6, 2.2);
  const blink = time % 3.7 < 0.12 ? 0.15 : 1;
  for (const at of [0.2, 4.6]) {
    oval(ctx, "#241a33", at, -12.9, 1.25, 1.8 * blink);
    if (blink === 1) oval(ctx, "#ffffff", at + 0.4, -13.5, 0.5);
  }
  oval(ctx, "#241a33", 5.8, -10.9, 1.1, 0.8);
  ctx.restore();
}
