import assert from "node:assert/strict";
import test from "node:test";
import { createSound } from "../examples/echo-valley/sound.ts";
import { spatialMix } from "../src/client/spatial3d.ts";

const listener = { x: 1, y: 2, z: 3 };

test("a camera turn shifts the same source between the stereo channels", () => {
  const source = { ...listener, z: -3 };
  assert.deepEqual(spatialMix(listener, 0, source), { pan: 0, gain: 0.5 });
  assert.deepEqual(spatialMix(listener, Math.PI / 2, source), { pan: 1, gain: 0.5 });
  assert.deepEqual(spatialMix(listener, -Math.PI / 2, source), { pan: -1, gain: 0.5 });
});

test("motion changes pan and gain in three dimensions, including at the listener", () => {
  assert.deepEqual(spatialMix(listener, 0, listener), { pan: 0, gain: 1 });
  assert.deepEqual(spatialMix(listener, 0, { ...listener, x: -5 }), { pan: -1, gain: 0.5 });
  assert.deepEqual(spatialMix(listener, 0, { ...listener, x: 13 }), { pan: 1, gain: 1 / 3 });
  assert.deepEqual(spatialMix(listener, 0, { ...listener, x: 4, y: 6 }, 5), { pan: 0.6, gain: 0.5 });
});

test("a half distance must be finite and positive", () => {
  for (const value of [0, -1, Infinity, NaN]) {
    assert.throws(() => spatialMix(listener, 0, listener, value), RangeError);
  }
});

test("Echo Valley runs silently before activation and after unavailable Web Audio", async () => {
  const sound = createSound();
  sound.update(listener, 0, [], listener);
  await assert.rejects(sound.enable(), /AudioContext/);
  sound.disable();
  sound.update(listener, 0, [], listener);
});
