// Plain JSON-compatible level data. A game could load the same objects from .json files.
// Doors name their target level and the arrival spawn there.

const legend = {
  "#": { name: "wall", solid: true },
  ".": { name: "grass" },
  ",": { name: "moss" },
  "~": { name: "water", solid: true },
};

export const meadow = {
  format: "simwren-level",
  version: 1,
  id: "meadow",
  legend,
  tiles: [
    "#############",
    "#....,......#",
    "#.~~.....,..#",
    "#.~~..###...#",
    "#.....#.....#",
    "#..,..#..~~.#",
    "#.........,.#",
    "#..,........#",
    "#############",
  ],
  spawns: [
    { id: "start-0", kind: "start", x: 1, y: 7 },
    { id: "start-1", kind: "start", x: 11, y: 7 },
    { id: "from-hollow", kind: "arrival", x: 6, y: 1 },
    { id: "door", kind: "door", x: 6, y: 2, data: { to: "hollow", arrive: "from-meadow" } },
    { id: "seed-1", kind: "seed", x: 4, y: 4 },
    { id: "seed-2", kind: "seed", x: 10, y: 3 },
    { id: "seed-3", kind: "seed", x: 7, y: 6 },
  ],
};

export const hollow = {
  format: "simwren-level",
  version: 1,
  id: "hollow",
  legend,
  tiles: [
    "#############",
    "#,,,,,#,,,,,#",
    "#,###,#,###,#",
    "#,#,,,,,,,#,#",
    "#,#,##,##,#,#",
    "#,,,,,,,,,,,#",
    "###,#####,###",
    "#,,,,,,,,,,,#",
    "#############",
  ],
  spawns: [
    { id: "from-meadow", kind: "arrival", x: 6, y: 7 },
    { id: "door", kind: "door", x: 6, y: 5, data: { to: "meadow", arrive: "from-hollow" } },
    { id: "seed-1", kind: "seed", x: 1, y: 1 },
    { id: "seed-2", kind: "seed", x: 11, y: 1 },
    { id: "seed-3", kind: "seed", x: 6, y: 3 },
    { id: "seed-4", kind: "seed", x: 1, y: 7 },
  ],
};
