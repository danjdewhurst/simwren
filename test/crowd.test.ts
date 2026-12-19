import assert from "node:assert/strict";
import test from "node:test";
import { measure, scenario } from "../examples/crowd/benchmark.ts";

test("crowd views exclude dead and distant actors and capture preserves results", async () => {
  const game = scenario(4, 128);
  const initial = game.initial();
  const near = initial.players[0];
  assert.ok(near && initial.players[3]);
  const state = { ...initial, crowd: [near, { ...near, hp: 0 }, initial.players[3]] };
  assert.deepEqual(game.view(state, 0), [near]);
  const next = game.step(state, [1, 1, 1, 1]);
  assert.equal(next.crowd[0]?.hp, 99);
  assert.equal(near.hp, 100);
  assert.equal(next.crowd[1]?.hp, 8);
  const normal = await measure(4, 128, 10, false);
  const captured = await measure(4, 128, 10, true);
  assert.deepEqual(normal.state, captured.state);
  assert.equal(normal.metrics.live.length, 10);
  assert.deepEqual(normal.metrics.live, captured.metrics.live);
  assert.deepEqual(normal.metrics.bytes, captured.metrics.bytes);
  assert.ok(normal.metrics.bytes.every(n => n > 0));
});
