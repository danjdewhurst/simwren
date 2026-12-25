import { type Level, parseLevels } from "../../src/level.ts";
import type { Box } from "../../src/physics.ts";
import type { Ground } from "./motion.ts";

const legend = {
  ".": { name: "air" },
  "#": { name: "rock", solid: true },
  m: { name: "mushroom", solid: true },
  "=": { name: "plank" },
  "^": { name: "thorns" },
  o: { name: "spark" },
  i: { name: "lantern" },
  L: { name: "great lantern" },
  w: { name: "thornback" },
  S: { name: "start" },
};
const level = (id: string, tiles: string[], hints: [column: number, text: string][]) => ({
  format: "simwren-level",
  version: 1,
  id,
  legend,
  tiles,
  // A hint shows from its column to the next one.
  spawns: hints.map(([x, text]) => ({ id: `hint-${x}`, kind: "hint", x, y: 0, data: text })),
});

/** The levels in order. A runner goes from left to right. */
const levels = parseLevels([
  level(
    "causeway",
    [
      "..................................................................................................",
      "..................................................................................................",
      "..................................................................................................",
      "...................................................................................ooo............",
      "...................................................................................===............",
      "..................................................................o.o.o....o......................",
      "..................o.....o...........o....................o................o.o..===oo...o......L...",
      ".....................o...o.........o.o.....oo...........===..i......w....................#########",
      "............o.....######............................o.......##############....i...^^..############",
      "...............o..######....i..............^^......===......##############...#####################",
      "...S...ooo..############..#########...###########...........##############...#####################",
      "########################..#########...###########...........##############...#####################",
      "########################..#########...###########...........##############...#####################",
      "########################..#########...###########...........##############...#####################",
    ],
    [
      [0, "Run to the right and light the great lantern."],
      [9, "Jump onto the step."],
      [15, "Hold the jump for longer to jump higher."],
      [21, "Run and jump over the sea."],
      [27, "This lantern is lit. A fall now brings you back here."],
      [40, "Thorns hurt. Jump over them."],
      [49, "Jump up through the planks."],
      [60, "Do not touch the thornback. It stays away from lanterns."],
      [77, "More sparks wait on the high planks."],
      [88, "Go to the great lantern."],
    ],
  ),
  level(
    "cliffs",
    [
      "............................................................................................................................................",
      "............................................................................................................................................",
      "..........................................................................o...o.............................................................",
      "........................................................................................................oo...o........o......o..............",
      "..............o...................................................o...i...^...w.............................................................",
      "...........o.....oo.................................................##############..................i...^^...^......o......o................",
      ".............########...o.....................oo........o.o.o.......##############...o.........o...#############..................oo...L....",
      "..........o..########..===............o.o.o..o..o......======....o..##############..===.......===..#############................############",
      ".............########........o......................................##############........o........#############................############",
      ".............########.......===...i.....w...........^^....w..i......##############.......===.......#############..mmm....mmm....############",
      "..S..oo...mm.########............############....##############.mmm.##############.................#############..###....###....############",
      "#####################............############....##############.###.##############.................#############..###....###....############",
      "#####################............############....##############.###.##############.................#############..###....###....############",
      "#####################............############....##############.###.##############.................#############..###....###....############",
    ],
    [
      [0, "Drop onto a mushroom to bounce high."],
      [21, "Take one plank at a time."],
      [33, "Thornbacks and thorns share this path."],
      [62, "Bounce up the cliff."],
      [82, "Use the planks to cross the bay."],
      [98, "Two jumps, one after the other."],
      [112, "Bounce from mushroom to mushroom."],
      [127, "The great lantern is close."],
    ],
  ),
  level(
    "lighthouse",
    [
      "...................................................................................................................................",
      ".........................................................o.........................................................................",
      "...............................o.o.o...............................................................................................",
      "...............................######............o.......^..i.........................................................o............",
      "....................o.......==.######.........o.===..#########...................................o....o.......o....................",
      "................o....................................#########.......oo........o.......o.o..o................===..............L....",
      "............o.............==.................o.......#########............o...===..................i..^............o....###########",
      "....................##...i.....o.^.o.................#########....o.................i....w..^......########.......===...###########",
      "................##..##..#############..............o.#########.....................#############...########.............###########",
      "..S..oo.....##..##..##..#############....i...mm...w..#########.....................#############...########.............###########",
      "##########..##..##..##..#############...######################...mmm....mmm........#############...########.............###########",
      "##########..##..##..##..#############...######################...###....###........#############...########.............###########",
      "##########..##..##..##..#############...######################...###....###........#############...########.............###########",
      "##########..##..##..##..#############...######################...###....###........#############...########.............###########",
    ],
    [
      [0, "Short jumps from rock to rock."],
      [24, "Tap for a low jump, or take the high way."],
      [40, "Bounce up to the plank."],
      [53, "Over the thorns, then down to the mushrooms."],
      [76, "Land on the plank."],
      [83, "Wait for the thornback to turn, then go."],
      [97, "Almost there. Mind the last thorns."],
      [118, "The last lantern. Light it!"],
    ],
  ),
]);

export const tile = 16;
export type Point = { x: number; y: number };
/** A thornback walks between two places at a fixed pace, so the level clock alone gives its place. */
export type Walker = { from: number; to: number; start: number; y: number };
export type Course = Ground & {
  id: string;
  rows: readonly string[];
  width: number;
  height: number;
  start: Point;
  thorns: readonly Box[];
  /** The centre of each spark. */
  sparks: readonly Point[];
  /** The places of the lanterns from left to right, at the bottom left of their tile. The last one ends the level. */
  lanterns: readonly Point[];
  walkers: readonly Walker[];
  hints: readonly { x: number; text: string }[];
};

/** Join equal tiles into rows and equal rows into boxes, so a runner meets few boxes. */
function boxes(rows: readonly string[], kinds: string): Box[] {
  const found: Box[] = [];
  rows.forEach((row, y) => {
    for (const match of row.matchAll(new RegExp(`[${kinds}]+`, "g"))) {
      const box = { x: match.index * tile, y: y * tile, width: match[0].length * tile, height: tile };
      const above = found.findIndex(
        old => old.x === box.x && old.width === box.width && old.y + old.height === box.y,
      );
      const old = found[above];
      if (old) found[above] = { ...old, height: old.height + tile };
      else found.push(box);
    }
  });
  return found;
}

export const walkerSize = { width: 14, height: 11 };
const pace = 1.25;

/** The left edge of a thornback and its direction. The clock can be a part of a tick for a picture. */
export function walkerAt({ from, to, start }: Walker, clock: number) {
  const way = to - from;
  // It starts to the left, toward the runners.
  const along = (((from - start + pace * clock) % (2 * way)) + 2 * way) % (2 * way);
  return along < way ? { x: from + along, facing: 1 } : { x: to - (along - way), facing: -1 };
}

function course({ id, tiles: rows, spawns }: Level): Course {
  const width = (rows[0]?.length ?? 0) * tile;
  const height = rows.length * tile;
  const all = (kind: string): Point[] =>
    rows
      .flatMap((row, y) => [...row].flatMap((key, x) => (key === kind ? [{ x: x * tile, y: y * tile }] : [])))
      .sort((a, b) => a.x - b.x);
  const free = (x: number, y: number) =>
    "#m=".includes(rows[y + 1]?.[x] ?? ".") && !"#m^iL".includes(rows[y]?.[x] ?? "#");
  const [start] = all("S");
  if (!start) throw new Error(`Level ${id} has no start`);
  return {
    id,
    rows,
    width,
    height,
    start,
    solids: [
      ...boxes(rows, "#m"),
      // Walls at both ends reach far above the level.
      ...[-tile, width].map(x => ({ x, y: -64 * tile, width: tile, height: 64 * tile + height })),
    ],
    planks: boxes(rows, "=").map(box => ({ ...box, height: 4 })),
    mushrooms: boxes(rows, "m"),
    thorns: all("^").map(({ x, y }) => ({ x: x + 3, y: y + 7, width: 10, height: 9 })),
    sparks: all("o").map(({ x, y }) => ({ x: x + tile / 2, y: y + tile / 2 })),
    lanterns: [...all("i"), ...all("L")].map(({ x, y }) => ({ x, y: y + tile })),
    walkers: all("w").map(({ x, y }) => {
      const row = y / tile;
      let [from, to] = [x / tile, x / tile];
      while (free(from - 1, row)) from--;
      while (free(to + 1, row)) to++;
      return {
        from: from * tile,
        to: (to + 1) * tile - walkerSize.width,
        start: x,
        y: y + tile - walkerSize.height,
      };
    }),
    hints: spawns.map(({ x, data }) => ({ x: x * tile, text: String(data) })),
  };
}
export const courses = [...levels.values()].map(course);
