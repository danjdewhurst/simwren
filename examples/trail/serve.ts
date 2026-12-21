import { randomBytes } from "node:crypto";
import type { Game } from "../../src/game.ts";
import { createRoomHost } from "../../src/server/host.ts";
import { requireLocalHost } from "../../src/server.ts";
import { runHost } from "../host.ts";
import { readExport } from "../studio/read.ts";
import {
  generate,
  parseLandscape,
  isSite,
  tile,
  type Landscape,
  type Site,
  width,
  depth,
} from "../terrain/landscape.ts";
import { canStep, walker } from "../terrain/game.ts";
import { columns, count, groundBytes, imageBytes, owner, pixels, side } from "./regions.ts";

export type Move = Site & { receipt: string };
export function hikers(map: Landscape, keys: string[]): Game<Site[], Move> {
  const { x, z } = walker(map).initial();
  let second: Site | undefined;
  for (let j = 0; j <= depth; j++)
    for (let i = 0; i <= width; i++) {
      if (
        map.cover[j]?.[i] === "grass" &&
        (!second || (x - i) ** 2 + (z - j) ** 2 > (x - second.x) ** 2 + (z - second.z) ** 2)
      )
        second = { x: i, z: j };
    }
  if (!second || (second.x === x && second.z === z)) throw new Error("Clear two grass points before play.");
  const start = second;
  function legal(state: Site[], slot: number, next: Move) {
    const p = state[slot];
    return !!p && next.receipt === keys[owner(next)] && canStep(map, p, next);
  }
  return {
    slots: 2,
    tickMs: 90,
    initial: () => [{ x, z }, { ...start }],
    accepts(v): v is Move {
      return isSite(v) && "receipt" in v && typeof v.receipt === "string" && /^[a-f0-9]{64}$/.test(v.receipt);
    },
    normalizeInput: ({ x, z, receipt }) => ({ x: x + 0, z: z + 0, receipt }),
    legal,
    step(state, inputs) {
      return state.map((p, i) => {
        const move = inputs[i];
        return move && legal(state, i, move) ? { x: move.x, z: move.z } : { ...p };
      });
    },
  };
}

function encode(map: Landscape, id: number) {
  const { world, cover } = tile(map, id % columns, Math.floor(id / columns));
  const ground = Buffer.alloc(groundBytes + 16),
    shade = Buffer.alloc(imageBytes + 16);
  for (const [j, row] of world.heights.entries())
    for (const [i, h] of row.entries()) {
      const x = world.origin.x + i,
        z = world.origin.z + j;
      const kind = cover[j]?.[i];
      const index = 9 * (j * side + i);
      ground.writeDoubleLE(h, index);
      ground[index + 8] = kind === "pine" ? 1 : kind === "river" ? 2 : 0;
      const west = map.heights[z]?.[x - 1] ?? h,
        north = map.heights[z - 1]?.[x] ?? h;
      const light = (2 * h - west - north) * 48;
      for (let v = 0; v < 8; v++)
        for (let u = 0; u < 8; u++) {
          const offset = 4 * ((8 * j + v) * pixels + 8 * i + u);
          const contour =
            (!u && Math.floor(h / 2) !== Math.floor(west / 2)) ||
            (!v && Math.floor(h / 2) !== Math.floor(north / 2));
          const rgb =
            kind === "river"
              ? [45, 157, 192]
              : kind === "pine" && Math.abs(u - 3.5) <= v / 2
                ? [18, 63, 52]
                : [60 + 7 * h + light, 150 + 3 * h + light, 130 - h + light];
          rgb.forEach((c, k) => {
            shade[offset + k] = Math.max(0, Math.min(255, c * (contour ? 0.73 : 1)));
          });
          shade[offset + 3] = 255;
        }
    }
  randomBytes(16).copy(ground, groundBytes);
  randomBytes(16).copy(shade, imageBytes);
  return { ground, shade, key: ground.toString("hex", groundBytes) + shade.toString("hex", imageBytes) };
}

export function trailHost(input: unknown = generate(116)) {
  const map = parseLandscape(input);
  const files: Parameters<typeof createRoomHost>[1] = {
    "/": ["text/html", "examples/trail/index.html"],
    "/src/client/simwren.svg": ["image/svg+xml", "docs/assets/simwren.svg"],
  };
  for (const name of [
    "examples/trail/client",
    "examples/trail/regions",
    "examples/terrain/landscape",
    "src/world3d",
    "src/client/lobby",
    "src/client/rooms",
  ])
    files["/" + name + ".js"] = ["text/javascript", "dist/" + name + ".js"];
  const keys = Array.from({ length: count }, (_, id) => {
    const { ground, shade, key } = encode(map, id);
    files["/ground/" + id] = ["application/octet-stream", ground];
    files["/shade/" + id] = ["application/octet-stream", shade];
    return key;
  });
  const host = createRoomHost(hikers(map, keys), files);
  requireLocalHost(host.server);
  return host;
}
runHost(
  import.meta,
  () => trailHost(process.argv[2] ? readExport(process.argv[2]) : undefined),
  "Terrain Trail",
  3197,
);
