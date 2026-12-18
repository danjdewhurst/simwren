import assert from "node:assert/strict";
import { test } from "node:test";
import { enableMirrorDash } from "../examples/plugins/game.ts";
import { columns, type Field, type Point, game as seedDash } from "../examples/seed-dash/game.ts";
import { gameId, rulesRevision } from "../examples/seed-dash/revision.ts";
import { simulate } from "../src/game.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";

test("a fresh Mirror Dash instance replays each recorded tick from the original targets", () => {
  const match = enableMirrorDash();
  const initial = match.game.initial();
  const recorder = createTraceRecorder<Field, Point>(gameId, match.rulesRevision, initial);
  const frames = [
    [{ x: 0, y: 4 }, null],
    [null, null],
    [null, { x: columns - 1, y: 4 }],
  ];
  const original = structuredClone(frames);
  try {
    let state = initial;
    for (const frame of frames) {
      state = match.game.step(state, frame);
      recorder.record(frame, state);
    }
    assert.deepEqual(
      state.birds.map(bird => bird.x),
      [4, 10],
    );
    assert.deepEqual(initial, seedDash.initial());
    assert.deepEqual(frames, original);
  } finally {
    match.unload();
  }

  assert.throws(() => simulate(match.game, [[null, null]]), { code: "unloaded" });
  assert.equal(match.rulesRevision, `${rulesRevision}+mirror-dash@1.0.0`);
  const trace: unknown = JSON.parse(JSON.stringify(recorder.snapshot()));
  const replay = enableMirrorDash();
  try {
    assert.deepEqual(replayTrace(replay.game, trace, replay.rulesRevision), {
      ok: true,
      ticks: frames.length,
      recordedRulesRevision: match.rulesRevision,
      rulesRevision: replay.rulesRevision,
    });
    const plain = replayTrace(seedDash, trace, rulesRevision);
    assert.ok(!plain.ok && plain.code === "divergence" && plain.tick === 1);
  } finally {
    replay.unload();
  }
});

test("Mirror Dash preserves the Seed Dash command predicate and normalization", () => {
  const match = enableMirrorDash();
  try {
    assert.deepEqual(match.game.normalizeInput?.({ x: -0, y: -0 }), { x: 0, y: 0 });
    for (const command of [
      { x: columns, y: 0 },
      { x: 0, y: 0, score: 5 },
    ]) {
      assert.throws(() => simulate(match.game, [[null, command]]), /Invalid input frame at slot 1/);
    }
  } finally {
    match.unload();
  }
});
