import type { Level } from "../../src/level3d.ts";
import { sample } from "./sample.ts";

const box = { asset: "crate", role: "dynamic", mass: 1, friction: 1 } as const;

export const momentum: Level = {
  ...sample,
  name: "Momentum yard",
  heights: sample.heights.map(row => row.map(() => 0)),
  assets: [{ id: "crate", color: "#bf753b", width: 1, height: 1, depth: 1, vertices: [] }],
  objects: [
    { ...box, x: 4, z: 10, mass: 2, friction: 0.3, impulseX: 10 },
    { ...box, x: 4, z: 8, shape: "ball", friction: 0.08, impulseX: 6, bounce: 0.75 },
    { ...box, x: 9, z: 5, elevation: 4.45, impulseX: -1.3 },
    { ...box, x: 7, z: 5, elevation: 1.8, impulseX: 2 },
    { ...box, x: 8, z: 5 },
  ],
  spawns: [
    { x: 2, z: 10 },
    { x: 2, z: 8 },
  ],
  gems: [{ x: 18, z: 14 }],
};
