// Write the synthetic Burrow Run sprite sheet that assets.json declares.
// Usage from the checkout: node examples/burrow/sprites.ts
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { png } from "../assets/media.ts";
import { sheetLayout } from "./render.ts";

type Pixel = [red: number, green: number, blue: number, alpha: number];

// The layout lives in render.ts, beside the clips that read it.
const { frameSize, columns, rows } = sheetLayout;

const clear: Pixel = [0, 0, 0, 0];
const ink: Pixel = [21, 21, 46, 255];
const beak: Pixel = [255, 184, 56, 255];
const feathers: Record<"coral" | "sky", [body: Pixel, wing: Pixel, belly: Pixel]> = {
  coral: [
    [255, 148, 108, 255],
    [196, 88, 64, 255],
    [255, 222, 196, 255],
  ],
  sky: [
    [130, 213, 255, 255],
    [56, 138, 196, 255],
    [214, 241, 255, 255],
  ],
};

/** A wren that hops one pixel per frame and raises its wing on odd frames. */
function wren(kind: "coral" | "sky", frame: number, x: number, y: number): Pixel {
  const [body, wing, belly] = feathers[kind];
  const lift = [0, 1, 2, 1][frame] as number;
  const v = y + lift;
  if (x === 10 && v === 6) return ink;
  if (x >= 12 && x <= 13 && v === 7) return beak;
  const head = (x - 10) ** 2 + (v - 7) ** 2 <= 6;
  const trunk = ((x - 7) / 5) ** 2 + ((v - 10) / 3.5) ** 2 <= 1;
  const tail = x >= 1 && x <= 3 && v >= 5 && v <= 9 && x >= 9 - v;
  const up = frame % 2 === 1;
  if (x >= 5 && x <= 8 && v === (up ? 8 : 10)) return wing;
  if (trunk && v >= 12) return belly;
  if (head || trunk || tail) return body;
  if (v === 14 && (x === 6 || x === 9)) return ink;
  return clear;
}

/** A seed with a glint that moves around it once per loop. */
function seed(frame: number, x: number, y: number): Pixel {
  const glint = [
    [7, 5],
    [9, 6],
    [9, 9],
    [7, 9],
  ][frame] as [number, number];
  if (x === glint[0] && y === glint[1]) return [255, 250, 224, 255];
  if (x >= 7 && x <= 8 && y >= 3 && y <= 4) return [255, 218, 94, 255];
  if (((x - 7.5) / 3) ** 2 + ((y - 7.5) / 4) ** 2 <= 1) return [215, 129, 50, 255];
  return clear;
}

/** Encode the 64 × 48 sheet of 16 × 16 frames. */
export function spriteSheet() {
  return png(columns * frameSize, Object.keys(rows).length * frameSize, (x, y) => {
    const frame = Math.floor(x / frameSize);
    const row = Math.floor(y / frameSize);
    const fx = x % frameSize,
      fy = y % frameSize;
    if (row === rows.seed) return seed(frame, fx, fy);
    return wren(row === rows.coral ? "coral" : "sky", frame, fx, fy);
  });
}

// Early Node 24 releases lack import.meta.main.
const main = process.argv[1];
if (import.meta.main ?? (main && existsSync(main) && import.meta.filename === realpathSync(main))) {
  writeFileSync(fileURLToPath(new URL("assets/sprites.png", import.meta.url)), spriteSheet());
}
