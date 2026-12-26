import { decode, encode, grid, type Point, type Stroke } from "./ink.ts";

type Context = CanvasRenderingContext2D;
const round = Math.PI * 2;
const fadeMs = 700;

/** A fixed list of numbers from 0 to 1, so the lights and drops stay in place when the window changes size. */
function scatter(count: number, seed: number) {
  let value = seed;
  return Array.from({ length: count }, () => {
    value = (value * 16807) % 2147483647;
    return value / 2147483647;
  });
}
function layer(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Foggy Pane requires a 2D canvas");
  return { canvas, ctx };
}
function glow(ctx: Context, x: number, y: number, radius: number, color: string, edge = 0.7) {
  const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, color);
  light.addColorStop(edge, color);
  light.addColorStop(1, `${color.slice(0, 7)}00`);
  ctx.fillStyle = light;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

/** The street at night. It stays dark, so a line in the fog is always easy to see. */
function paintNight(ctx: Context, width: number, height: number) {
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  for (const [stop, color] of [
    [0, "#0d1633"],
    [0.55, "#2a2350"],
    [0.8, "#4b2a4c"],
    [1, "#1a1730"],
  ] as const)
    sky.addColorStop(stop, color);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  const colors = ["#ff9d4252", "#ffd08045", "#e8577a4d", "#4fb7c452", "#8f7cf04d"];
  const places = scatter(44 * 3, 77);
  for (let i = 0; i < 44; i++) {
    const [x = 0, y = 0, size = 0] = places.slice(i * 3, i * 3 + 3);
    glow(
      ctx,
      x * width,
      height * (0.32 + y * 0.62),
      width * (0.02 + size * 0.055),
      colors[i % colors.length] ?? "",
      0.86,
    );
  }
  glow(ctx, width * 0.82, height * 0.16, width * 0.07, "#f4e7c26b", 0.6);
}

/** Cold breath on the glass: a pale coat with soft clouds and small drops. */
function paintMist(ctx: Context, width: number, height: number) {
  const mist = ctx.createLinearGradient(0, 0, 0, height);
  mist.addColorStop(0, "#c9d5dfef");
  mist.addColorStop(0.6, "#bccad6f5");
  mist.addColorStop(1, "#aebfcdf2");
  ctx.fillStyle = mist;
  ctx.fillRect(0, 0, width, height);
  const clouds = scatter(36 * 3, 5);
  for (let i = 0; i < 36; i++) {
    const [x = 0, y = 0, size = 0] = clouds.slice(i * 3, i * 3 + 3);
    glow(ctx, x * width, y * height, width * (0.08 + size * 0.16), i % 2 ? "#e6eef51c" : "#93a8ba1c", 0.1);
  }
  const drops = scatter(150 * 3, 31);
  for (let i = 0; i < 150; i++) {
    const [x = 0, y = 0, size = 0] = drops.slice(i * 3, i * 3 + 3);
    const radius = width * (0.0012 + size * size * 0.0032);
    ctx.fillStyle = "#7f95aa66";
    ctx.beginPath();
    ctx.arc(x * width, y * height, radius, 0, round);
    ctx.fill();
    ctx.fillStyle = "#ffffff8c";
    ctx.beginPath();
    ctx.arc(x * width - radius * 0.3, y * height - radius * 0.3, radius * 0.4, 0, round);
    ctx.fill();
  }
}

type Trail = { wide: boolean; points: Point[] };
/** Join the strokes that continue each other into whole lines. */
function trails(strokes: readonly Stroke[]) {
  const result: Trail[] = [];
  for (const { more, wide, points } of strokes) {
    const last = result.at(-1);
    if (more && last) last.points.push(...decode(points));
    else result.push({ wide, points: decode(points) });
  }
  return result;
}
function trace(ctx: Context, { points }: Trail, width: number, height: number) {
  const place = ({ x, y }: Point) => [(x / grid) * width, (y / grid) * height] as const;
  const [first] = points;
  if (!first) return;
  ctx.beginPath();
  ctx.moveTo(...place(first));
  if (points.length === 1) {
    // Chromium draws nothing for a line of no length, so a tap needs a very short one.
    const [x, y] = place(first);
    ctx.lineTo(x + 0.1, y);
  }
  let last = first;
  const far = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) > grid * 0.04;
  for (let i = 1; i < points.length; i++) {
    const point = points[i] as Point;
    const next = points[i + 1];
    const [x, y] = place(point);
    // A long step comes from a very fast move or a straight line, so keep its corner.
    const corner = !next || far(last, point) || far(point, next);
    last = point;
    if (corner) {
      ctx.lineTo(x, y);
      continue;
    }
    // Pass through the middle of each pair, so the corners become curves.
    const [nx, ny] = place(next);
    ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
  }
  ctx.stroke();
}

/** Small drawings for the start screen, as if a friend tried the glass first. The numbers are per cent. */
export const doodles: readonly Stroke[] = [
  // A boat on two waves.
  [9, 29, 13, 37, 29, 37, 33, 29, 9, 29],
  [20, 29, 20, 9, 31, 25, 20, 25],
  [6, 43, 10, 40, 14, 43, 18, 40, 22, 43, 26, 40, 30, 43, 34, 40],
  // A face.
  Array.from({ length: 21 }, (_, i) => [
    50 + 8 * Math.cos((i / 20) * round),
    23 + 10.7 * Math.sin((i / 20) * round),
  ]).flat(),
  [47, 20],
  [53, 20],
  [45.5, 26, 47.5, 29, 50, 30, 52.5, 29, 54.5, 26],
  // A house.
  [68, 24, 79, 9, 90, 24],
  [71, 22, 71, 41, 87, 41, 87, 22],
  [77, 41, 77, 30, 82, 30, 82, 41],
].map((numbers, i) => ({
  id: -1 - i,
  wide: false,
  more: false,
  points: encode(
    Array.from({ length: numbers.length / 2 }, (_, at) => ({
      x: Math.round(((numbers[at * 2] ?? 0) / 100) * grid),
      y: Math.round(((numbers[at * 2 + 1] ?? 0) / 100) * grid),
    })),
  ),
}));

/** Draw the window. Nothing here changes the game. */
export function createWindow(canvas: HTMLCanvasElement) {
  const screen = canvas.getContext("2d");
  if (!screen) throw new Error("Foggy Pane requires a 2D canvas");
  let night = layer(1, 1);
  let mist = layer(1, 1);
  let fog = layer(1, 1);
  let ghost: { canvas: HTMLCanvasElement; since: number } | undefined;
  let shown: readonly Stroke[] | undefined;
  let changed = true;

  function wipe(strokes: readonly Stroke[]) {
    const { ctx } = fog;
    const { width, height } = canvas;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(mist.canvas, 0, 0);
    ctx.lineCap = ctx.lineJoin = "round";
    const lines = trails(strokes);
    // A finger pushes water to the side, so each line has a bright edge.
    for (const [extra, mode, color] of [
      [0.007, "source-over", "#f2f8fcd9"],
      [0, "destination-out", "#000000f5"],
    ] as const) {
      ctx.globalCompositeOperation = mode;
      ctx.strokeStyle = color;
      for (const line of lines) {
        ctx.lineWidth = width * ((line.wide ? 0.062 : 0.017) + extra);
        trace(ctx, line, width, height);
      }
    }
  }
  return {
    resize(width: number, height: number) {
      canvas.width = width;
      canvas.height = height;
      night = layer(width, height);
      mist = layer(width, height);
      fog = layer(width, height);
      paintNight(night.ctx, width, height);
      paintMist(mist.ctx, width, height);
      ghost = undefined;
      changed = true;
    },
    /** Draw only when the picture changes. A clean pane fogs over, unless the player asks for less motion. */
    draw(strokes: readonly Stroke[], now: number, still: boolean) {
      if (!changed && !ghost && strokes === shown) return;
      const { width, height } = canvas;
      if (changed || strokes !== shown) {
        // New ink ends the fade, or the old fog would hide it.
        if (strokes.length) ghost = undefined;
        else if (shown?.length && !still && !changed) {
          const old = layer(width, height);
          old.ctx.drawImage(fog.canvas, 0, 0);
          ghost = { canvas: old.canvas, since: now };
        }
        wipe(strokes);
        shown = strokes;
        changed = false;
      }
      const part = ghost && !still ? Math.min(1, (now - ghost.since) / fadeMs) : 1;
      screen.drawImage(night.canvas, 0, 0);
      if (ghost && part < 1) screen.drawImage(ghost.canvas, 0, 0);
      else ghost = undefined;
      screen.globalAlpha = Math.max(0, part);
      screen.drawImage(fog.canvas, 0, 0);
      screen.globalAlpha = 1;
      // Light on the glass from inside the room.
      const shine = screen.createLinearGradient(0, 0, width, height * 0.7);
      shine.addColorStop(0.1, "#ffffff00");
      shine.addColorStop(0.18, "#ffffff1f");
      shine.addColorStop(0.27, "#ffffff00");
      shine.addColorStop(0.31, "#ffffff14");
      shine.addColorStop(0.34, "#ffffff00");
      screen.fillStyle = shine;
      screen.fillRect(0, 0, width, height);
    },
  };
}
