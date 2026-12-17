import assert from "node:assert/strict";
import test from "node:test";
import { game, type Move } from "../examples/lantern-yard/game.ts";
import { simulate } from "../src/game.ts";
import { createTraceRecorder, replayTrace } from "../src/testing/index.ts";

function body<T>(value: T | undefined): T {
  assert.ok(value);
  return value;
}

const idle: Move = { x: 0, z: 0, jump: false, throw: false };
const forward = { ...idle, z: -1 };
const toss = { ...idle, throw: true };

test("Lantern Yard rejects client body updates, extra fields and invalid controls", () => {
  for (const value of [
    null,
    [],
    {},
    { ...idle, x: 2 },
    { ...idle, z: 0.2 },
    { ...idle, z: "1" },
    { ...idle, jump: 1 },
    { ...idle, throw: null },
    { ...idle, slot: 1 },
    { ...idle, y: 15 },
  ]) {
    assert.equal(game.accepts(value), false);
  }
  assert.deepEqual(game.normalizeInput?.({ ...idle, x: -0 }), idle);
  assert.throws(() => simulate(game, [[null, { ...idle, x: Infinity }]]), /Invalid input frame at slot 1/);
});

test("Lantern Yard replays every tick with contacts, jumps and recycled balls after JSON transport", () => {
  let state = game.initial();
  const recorder = createTraceRecorder<typeof state, Move>("lantern-yard", "1", state);
  for (let tick = 0; tick < 60; tick++) {
    const frame = [
      { ...forward, throw: true },
      { ...toss, jump: tick % 20 === 0, x: tick < 30 ? -1 : 1 },
    ];
    const before = JSON.stringify(state);
    const next = game.step(state, frame);
    assert.equal(JSON.stringify(state), before);
    state = JSON.parse(JSON.stringify(next));
    recorder.record(frame, next);
    assert.equal(state.view.balls.length, Math.min(8, 2 * (1 + Math.floor(tick / 10))));
  }
  const result = replayTrace(game, JSON.parse(JSON.stringify(recorder.snapshot())), "1");
  assert.ok(result.ok);
  assert.equal(result.ticks, 60);
  assert.deepEqual(game.view(state, 0), game.view(state, 1));
  assert.deepEqual(Object.keys(game.view(state, 0)).sort(), ["balls", "crates", "players", "tick"]);
});

test("A solo player pushes a crate up to the wall and stops on a null frame", () => {
  const state = simulate(
    game,
    Array.from({ length: 40 }, () => [forward, null]),
  );
  const crate = body(state.view.crates[0]);
  assert.ok(crate.z < -5.3 && crate.z > -5.5);
  assert.ok(body(state.view.players[0]).z > crate.z + 1);
  assert.ok(Math.abs(body(state.view.players[1]).z - 2) < 0.01);
  const diagonal = game.step(game.initial(), [{ ...forward, x: 1 }, null]);
  const player = body(diagonal.view.players[0]);
  const distance = Math.hypot(player.x + 2, player.z - 2);
  assert.ok(distance > 0.18 && distance <= 0.2);
  const stopped = body(game.step(diagonal, [null, null]).view.players[0]);
  assert.ok(Math.hypot(player.x - stopped.x, player.z - stopped.z) < 0.01);
  assert.equal(stopped.dx, player.dx);
});

test("Jumps need support and a thrown ball rebounds from the floor", () => {
  let state = game.initial();
  const jump = { ...idle, jump: true };
  for (let tick = 0; tick < 20; tick++) {
    state = game.step(state, [tick === 0 ? toss : null, jump]);
    if (tick === 10) assert.ok(body(state.view.players[1]).y > 2.2);
    if (tick === 15) assert.ok(body(state.view.balls[0]).y < 0.4);
  }
  assert.ok(body(state.view.players[1]).y < 0.8);
  assert.ok(body(state.view.balls[0]).y > 0.8);
  assert.ok(body(game.step(state, [null, jump]).view.players[1]).y > 1);
});

test("A player can land on a crate and jump from its top", () => {
  const state = simulate(
    game,
    Array.from({ length: 21 }, (_, tick) => [tick < 15 ? { ...forward, jump: tick === 0 } : null, null]),
  );
  const top = body(state.view.players[0]).y;
  assert.ok(top > 1.9 && top < 2);
  const next = game.step(state, [{ ...idle, jump: true }, null]);
  assert.ok(body(next.view.players[0]).y > top + 0.25);
});

test("the checkout CLI replays Lantern Yard without trusting saved solver bytes", async t => {
  const { command } = await import("./cli-process.ts");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { mkdtempSync, rmSync, readFileSync, writeFileSync } = await import("node:fs");
  const path = mkdtempSync(join(tmpdir(), "lantern-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const file = join(path, "yard.json");
  const match = command(["playtest", "--game", "lantern-yard", "--record", file]);
  assert.equal(match.repeatable, true);
  assert.equal(command(["replay", file]).ticks, 60);
  const invalid = JSON.parse(readFileSync(file, "utf8"));
  invalid.restored = true;
  invalid.initialState.snapshot = "bad";
  writeFileSync(file, JSON.stringify(invalid));
  const failure = command(["replay", file], 1);
  assert.equal(failure.tick, 0);
});
