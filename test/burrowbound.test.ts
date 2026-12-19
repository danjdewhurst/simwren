import assert from "node:assert/strict";
import test from "node:test";
import { game, initial, limit } from "../examples/burrowbound/game.ts";
import { roster } from "../examples/burrowbound/roster.ts";

const player = (x: number, y: number, hp = 3) => ({ x, y, hp });
const idle = [null, null];

test("Burrowbound accepts only movement and action commands", () => {
  for (const value of ["act", "restart", "up", "down", "left", "right"]) assert.ok(game.accepts(value));
  for (const value of [null, 0, {}, "constructor", "toString", ["act"], ""]) assert.ok(!game.accepts(value));
});

test("walls and the closed gate block movement; both players can move together at full reach", () => {
  const start = { ...initial(2), players: [player(1, 4), player(7, 4)], enemies: [] };
  assert.deepEqual(game.step(start, ["left", "left"]).players, [player(1, 4), player(6, 4)]);
  assert.deepEqual(game.step(start, [null, "right"]).players, start.players);
  assert.deepEqual(game.step(start, ["right", "right"]).players, [player(2, 4), player(8, 4)]);
  const gate = { ...start, players: [player(14, 5), player(14, 6)] };
  assert.deepEqual(game.step(gate, ["right", null]).players, gate.players);
});

test("both plates must be occupied together and the gate then stays open", () => {
  const start = initial(42);
  const x = start.plates[0]?.x;
  assert.ok(x);
  start.players = [player(x, 3), player(x, 6)];
  assert.equal(game.step(start, idle).open, false);
  const opened = game.step(start, [null, "down"]);
  assert.ok(opened.open);
  const away = game.step(opened, ["down", "up"]);
  assert.ok(away.open);
  assert.equal(game.step({ ...away, players: [player(14, 5), player(13, 6)] }, idle).floor, 1);
  const next = game.step({ ...away, players: [player(14, 5), player(15, 6)] }, idle);
  assert.equal(next.floor, 2);
  assert.equal(next.open, false);
  assert.equal(next.tick, 3);
});

test("a shared action breaks the wall once and simultaneous arrivals share one coin", () => {
  const start = initial(17);
  const secret = start.secret;
  assert.ok(secret);
  const y = secret.y === 2 ? 3 : 7;
  const move = y === 3 ? "up" : "down";
  start.players = [player(secret.x, y), player(secret.x, y)];
  const copy = structuredClone(start);
  const opened = game.step(start, ["act", "act"]);
  assert.deepEqual(start, copy);
  assert.equal(opened.secret, null);
  assert.ok(!opened.walls.includes(secret));
  const inside = game.step(opened, [move, move]);
  assert.equal(game.step(inside, [move, move]).gold, 1);
});

test("enemy contact hurts, adjacent enemies bite after a grace turn and melee protects both players", () => {
  const start = { ...initial(9), players: [player(2, 4), player(2, 6)], enemies: [{ x: 2, y: 5 }], tick: 7 };
  assert.deepEqual(game.step({ ...start, tick: 0 }, ["down", null]).players, [player(2, 4, 2), player(2, 6)]);
  assert.deepEqual(game.step(start, ["down", null]).players, [player(2, 4, 2), player(2, 6, 2)]);
  const safe = game.step(start, ["act", "up"]);
  assert.deepEqual(safe.enemies, []);
  assert.deepEqual(safe.players, [player(2, 4), player(2, 5)]);
  const approached = game.step({ ...start, players: [player(1, 4), player(1, 6)] }, ["right", "right"]);
  assert.deepEqual(approached.players, start.players);
});

test("traps hurt on entry, a fallen partner needs help and a double fall ends the run", () => {
  const start = { ...initial(5), players: [player(5, 4, 1), player(5, 6, 1)], enemies: [] };
  const down = game.step(start, ["down", null]);
  assert.deepEqual(game.step(down, ["act", null]).players, down.players);
  const saved = game.step(down, ["up", "act"]);
  assert.deepEqual(saved.players, [player(5, 5, 2), player(5, 6, 1)]);
  assert.deepEqual(game.step(saved, idle).players, saved.players);
  assert.equal(game.step(start, ["down", "up"]).outcome, "lost");
});

test("timeout waits for restart and converts gold into a capped health bonus", () => {
  const ended = game.step({ ...initial(10), tick: limit - 1, gold: 9 }, idle);
  assert.equal(ended.outcome, "lost");
  assert.deepEqual(game.step(ended, ["up", null]), ended);
  const fresh = game.step(ended, [null, "restart"]);
  assert.deepEqual(fresh, initial(11, 1));
  assert.equal(fresh.players[0]?.hp, 4);
  assert.equal(game.step({ ...ended, rank: 2, gold: 20 }, ["restart", null]).rank, 3);
});

test("the first upgrade unlocks a two-step lantern revive", () => {
  const start = { ...initial(3), players: [player(2, 4), player(2, 6, 0)] };
  assert.equal(game.step(start, ["act", null]).players[1]?.hp, 0);
  assert.equal(game.step({ ...start, rank: 1 }, ["act", null]).players[1]?.hp, 2);
});

test("a survivor can detour beyond the tether after a fall on floor three", () => {
  let state = initial(6);
  for (let i = 0; i < 2; i++)
    state = game.step({ ...state, open: true, players: [player(15, 5), player(14, 5)] }, idle);
  const fallen = game.step({ ...state, players: [player(1, 8, 1), player(5, 7)] }, ["down", null]);
  assert.equal(fallen.players[0]?.hp, 0);
  assert.equal(game.step(fallen, [null, "up"]).players[1]?.y, 6);
});
test("late attacks cannot dismiss an expedition result", () => {
  const end = game.step({ ...initial(3), tick: limit - 1 }, idle);
  assert.deepEqual(game.step(end, ["act", null]), end);
});

test("a late partner stays in tether range near the exit", () => {
  const before = { ...initial(1), tick: 9, gold: 9, enemies: [], players: [player(12, 4), player(13, 4, 1)] };
  const away = roster(before, 1, "disconnected", 9);
  const back = roster(away, 1, "resumed", 9);
  assert.deepEqual(back, before);
  assert.equal(game.step(back, ["right", null]).players[0]?.x, 13);
  const fresh = roster(away, 1, "joined", 9);
  assert.equal(fresh.gold, 9);
  assert.deepEqual(fresh.players[1], player(12, 4));
  assert.equal(game.step(fresh, [null, "right"]).players[1]?.x, 13);
});
