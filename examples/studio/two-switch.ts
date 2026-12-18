import type { Level } from "../../src/level3d.ts";
import { sample } from "./sample.ts";

// Both switches must be on at the same time, in either order.
export const puzzle: Level = {
  ...sample,
  name: "Two switches",
  heights: sample.heights.map(row => row.map(() => 0)),
  spawns: [
    { x: 2, z: 4 },
    { x: 2, z: 8 },
  ],
  gems: [],
  objects: [
    { asset: "crate", role: "switch", x: 4, z: 4 },
    { asset: "crate", role: "switch", x: 4, z: 8 },
    { asset: "crate", role: "door", x: 8, z: 4, channel: 2 },
  ],
  rules: {
    variables: [{ name: "count", initial: 0 }],
    handlers: [
      ...[4, 8].flatMap(z => {
        const on = { role: "switch" as const, x: 4, z, active: true };
        return [
          { on, conditions: [], actions: [{ add: "count", amount: 1 }] },
          { on: { ...on, active: false }, conditions: [], actions: [{ add: "count", amount: -1 }] },
        ];
      }),
      // Apply both switch changes before testing the final count.
      ...[4, 8].map(z => ({
        on: { role: "switch" as const, x: 4, z, active: true },
        conditions: [{ variable: "count", equals: 2 }],
        actions: [{ channel: 2, active: true }, { outcome: "win" as const }],
      })),
    ],
  },
};
