import assert from "node:assert/strict";
import test from "node:test";
import { step } from "../examples/studio/controls.ts";

test("a movement direction becomes the nearest of eight steps", () => {
  for (let i = 0; i < 16; i++) {
    // Keep 22.5 degrees between samples, and stay off the exact borders.
    const angle = ((i * 22.5 + 5) * Math.PI) / 180;
    const nearest = (Math.round((i * 22.5 + 5) / 45) * Math.PI) / 4;
    for (const length of [0.25, 1]) {
      assert.deepEqual(step({ x: Math.cos(angle) * length, y: Math.sin(angle) * length }), {
        x: Math.round(Math.cos(nearest)) + 0,
        z: Math.round(Math.sin(nearest)) + 0,
      });
    }
  }
  assert.deepEqual(step({ x: 0, y: 0 }), { x: 0, z: 0 });
});
