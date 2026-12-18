import type { Level, Placement } from "../../src/level3d.ts";

function grove(asset: string, ...cells: [number, number][]): Placement[] {
  return cells.map(([x, z]) => ({ asset, x, z }));
}

function elevation(x: number, z: number) {
  const hill = (cx: number, cz: number, steps: number) => steps - Math.hypot(cx - x, cz - z);
  return Math.round(Math.max(0, hill(4, 3, 6), hill(16, 5, 5), hill(5, 13, 4), hill(17, 13, 3))) / 4;
}

export const sample: Level = {
  version: 1,
  name: "Sunrise Grove",
  heights: Array.from({ length: 17 }, (_, z) => Array.from({ length: 21 }, (_, x) => elevation(x, z))),
  assets: [
    { id: "pine", color: "#247559", width: 0.7, depth: 0.7, height: 2.6, vertices: [] },
    { id: "oak", color: "#86b73a", width: 0.7, depth: 0.7, height: 2.2, vertices: [] },
    { id: "rock", color: "#8192a6", width: 0.95, depth: 0.95, height: 0.75, vertices: [] },
    { id: "crate", color: "#bf753b", width: 0.85, depth: 0.85, height: 0.85, vertices: [] },
  ],
  objects: [
    ...grove("pine", [2, 3], [3, 2], [5, 2], [7, 3], [2, 6], [6, 6]),
    ...grove("pine", [12, 2], [14, 2], [17, 3], [18, 5], [13, 7], [18, 9]),
    ...grove("pine", [2, 11], [3, 13], [5, 14], [17, 13], [18, 12]),
    ...grove("oak", [3, 8], [6, 11], [10, 2], [11, 6], [16, 8], [13, 14]),
    ...grove("rock", [2, 4], [6, 3], [7, 7], [3, 11], [11, 3], [17, 5], [16, 13], [7, 14]),
    { asset: "crate", x: 6, z: 8, role: "switch", channel: 1 },
    { asset: "crate", x: 12, z: 10, role: "dynamic", gravity: 10, bounce: 0.4, elevation: 1 },
    { asset: "crate", x: 13, z: 10, role: "door", channel: 1 },
    { asset: "crate", x: 16, z: 6, role: "lift", channel: 1 },
  ],
  spawns: [
    { x: 9, z: 12 },
    { x: 11, z: 12 },
  ],
  gems: [
    { x: 9, z: 9 },
    { x: 4, z: 9 },
    { x: 4, z: 4 },
    { x: 15, z: 4 },
    { x: 15, z: 12 },
  ],
};
export const starter: NonNullable<Level["panels"]> = [
  { layout: "HUD", text: "Gems · {gems}", page: "", when: "", buttons: [] },
  { layout: "Inventory", text: "{item}", page: "", when: "item", buttons: [] },
  {
    layout: "Menu",
    text: "Forest outpost",
    page: "start",
    when: "",
    buttons: [{ label: "Talk to the ranger", page: "gifts", item: "" }],
  },
  {
    layout: "Dialogue",
    text: "Choose a gift for the trail.",
    page: "gifts",
    when: "",
    buttons: [
      { label: "Take a lantern", page: "start", item: "Brass lantern" },
      { label: "Take a map", page: "start", item: "Trail map" },
    ],
  },
];

export const crossroads: NonNullable<Level["quest"]> = {
  scope: "individual",
  objective: "The grove needs a keeper. Will you answer the call?",
  branches: [
    {
      id: "trail",
      from: "start",
      choice: "Follow the lantern",
      objective: "Choose a home for the last seed.",
      when: "",
      reward: "Lantern",
    },
    {
      id: "ridge",
      from: "trail",
      choice: "Plant on the ridge",
      objective: "The pine shelters the valley.",
      when: "",
      reward: "Pine badge",
    },
    {
      id: "brook",
      from: "trail",
      choice: "Plant by the brook",
      objective: "The willow shades the water.",
      when: "",
      reward: "Willow badge",
    },
  ],
};
