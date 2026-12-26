import assert from "node:assert/strict";
import test from "node:test";
import { blend } from "../examples/thornwall/art.ts";
import { bots } from "../examples/thornwall/bot.ts";
import {
  type Beetle,
  columns,
  entries,
  game,
  initial,
  type Move,
  nest,
  refusal,
  rows,
  routes,
  type State,
} from "../examples/thornwall/game.ts";
import { project } from "../examples/thornwall/match.ts";
import { acceptsCommand } from "../src/game.ts";
import { runBots } from "../src/testing/index.ts";

const at = (x: number, y: number) => y * columns + x;
const beetle = (cell: number, to: number, more: Partial<Beetle> = {}): Beetle => ({
  id: 1,
  kind: "scout",
  hp: 3,
  maxHp: 3,
  cell,
  to,
  walked: 0,
  ...more,
});
/** A wave in progress with no beetles left to enter. */
const active = (more: Partial<State>): State => ({ ...initial(), rest: 0, ...more });

test("both bots hold the nest for six waves and every tick replays", () => {
  const { result, trace, summary } = project.playtest();
  assert(result.ok);
  assert.equal(summary.repeatable, true);
  assert.equal(result.state.outcome, "won");
  assert(project.replay(JSON.parse(JSON.stringify(trace))).ok);
});

test("two players win with each seed and an empty garden loses", () => {
  // The test above checks the trace and its replay, so one plain run is enough for each other seed.
  for (const seed of [0, 2, 3, 4, 5, 7, 42, 0xffffffff]) {
    const rules = { ...game, initial: () => initial(seed) };
    const match = { maxTicks: 3000, done: (state: State) => state.outcome !== null };
    const played = runBots(rules, { ...match, bots });
    assert(played.ok, String(seed));
    assert.equal(played.state.outcome, "won", String(seed));
    const idle = runBots(rules, { ...match, bots: [() => null, () => null] });
    assert.equal(idle.state.outcome, "lost", String(seed));
  }
});

test("players cannot close the last way or trap a beetle", () => {
  // Column 7 has no rocks. Fill it except for its last row.
  const thorns = Array.from({ length: rows - 1 }, (_, y) => ({ cell: at(7, y), owner: 0, wait: 0 }));
  const state = active({ thorns });
  assert.equal(refusal(state, 0, at(7, rows - 1)), "Leave a way through for the beetles.");
  assert.equal(game.legal?.(state, 0, { build: at(7, rows - 1) }), false);
  assert.equal(refusal(state, 0, at(8, 0)), null);

  // Each build is legal alone. Together they would close the last two gaps.
  const pair = active({ thorns: thorns.slice(1) });
  const moves: Move[] = [{ build: at(7, 0) }, { build: at(7, rows - 1) }];
  for (const [slot, move] of moves.entries()) assert(acceptsCommand(game, pair, slot, move));
  const next = game.step(pair, moves);
  assert.equal(next.thorns.length, rows - 1);
  assert.deepEqual(next.coins, [30, 40]);
  assert(routes(next.thorns.map(({ cell }) => cell))(entries[0] as number).distance > 0);
});

test("a tile has one thorn, and only its owner can dig it up", () => {
  const cell = at(6, 6);
  const both = game.step(initial(), [{ build: cell }, { build: cell }]);
  assert.deepEqual(both.thorns, [{ cell, owner: 0, wait: 0 }]);
  assert.deepEqual(both.coins, [30, 40]);
  assert.equal(game.legal?.(both, 1, { sell: cell }), false);
  const sold = game.step(both, [{ sell: cell }, null]);
  assert.deepEqual([sold.thorns, sold.coins], [[], [36, 40]]);
});

test("a refused tile gives its reason", () => {
  const state = active({ beetles: [beetle(at(5, 5), at(6, 5))], coins: [9, 40] });
  assert.match(refusal(state, 1, nest) ?? "", /gates and the nest/);
  assert.match(refusal(state, 1, at(4, 3)) ?? "", /rock/);
  for (const cell of [at(5, 5), at(6, 5)]) assert.match(refusal(state, 1, cell) ?? "", /beetle/);
  assert.match(refusal(state, 0, at(1, 0)) ?? "", /10 coins/);
  assert.equal(refusal({ ...state, outcome: "won" }, 1, at(1, 0)), "The round is over.");
});

test("malformed commands are refused before the rules read them", () => {
  const bad = [null, [], {}, "start", { build: -1 }, { build: columns * rows }, { build: 1.5 }];
  for (const value of [...bad, { build: "1" }, { build: 1, sell: 1 }, { sell: null }, { plant: 1 }])
    assert.equal(game.accepts(value), false, JSON.stringify(value));
  for (const value of ["ready", "restart", { build: 0 }, { sell: 0 }]) assert(game.accepts(value));
});

test("a thorn hits the beetle nearest the nest and both players share the bounty", () => {
  const thorns = [{ cell: at(8, 4), owner: 1, wait: 0 }];
  const beetles = [beetle(at(7, 4), at(7, 5)), beetle(at(9, 4), at(10, 4), { id: 2, hp: 1 })];
  const next = game.step(active({ thorns, beetles }), [null, null]);
  assert.deepEqual(
    next.beetles.map(({ id }) => id),
    [1],
  );
  assert.deepEqual(next.coins, [41, 41]);
  assert.equal(next.shots.length, 1);
  assert.equal(game.step(next, [null, null]).shots.length, 0);
});

test("several beetles that arrive together leave the nest at zero", () => {
  const last = nest - 1;
  const beetles = [1, 2, 3].map(id => beetle(last, nest, { id, walked: 2 }));
  const next = game.step(active({ lives: 2, beetles }), [null, null]);
  assert.deepEqual([next.lives, next.outcome, next.beetles.length], [0, "lost", 0]);
  assert.equal(acceptsCommand(game, next, 0, { build: 0 }), false);
  const again = game.step({ ...next, random: 99 }, ["restart", null]);
  assert.deepEqual(again, initial(99));
});

test("altered commands and idle players keep every invariant", () => {
  const result = project.fuzz({ runs: 4, seed: 5 });
  assert(result.ok, JSON.stringify(result));
  // The bots only build. The list also covers the other commands.
  for (const label of ["build", "ready", "sell"])
    assert((result.commands?.[label]?.accepted ?? 0) > 0, label);
  // Only a finished match accepts a restart. Fuzz plays on after the outcome and reaches it.
  assert((result.commands?.restart?.accepted ?? 0) > 0);
});

test("the display moves each beetle steadily across a tile change", () => {
  const from = active({ beetles: [beetle(at(5, 4), at(6, 4), { walked: 2 })] });
  const to = active({ beetles: [beetle(at(6, 4), at(7, 4))] });
  const half = blend(from, to, 0.5).beetles[0];
  assert.deepEqual([half?.cell, half?.to, half?.walked], [at(5, 4), at(6, 4), 2.5]);
  assert.equal(blend({ ...from, serial: 9 }, to, 0.5), to);
});

test("a thorn shoots every five ticks and reloads during a rest", () => {
  const thorns = [{ cell: at(8, 4), owner: 0, wait: 0 }];
  // The beetle walks away from the nest side by side with the thorn and has plenty of health.
  let state = active({ thorns, beetles: [beetle(at(7, 4), at(7, 5), { kind: "shell", hp: 90, maxHp: 90 })] });
  const fired: number[] = [];
  for (let tick = 1; tick <= 11; tick++) {
    state = game.step(state, [null, null]);
    if (state.shots.length) fired.push(tick);
  }
  assert.deepEqual(fired, [1, 6, 11]);
  let resting: State = { ...initial(), thorns: [{ cell: at(8, 4), owner: 0, wait: 4 }] };
  for (let tick = 0; tick < 5; tick++) resting = game.step(resting, [null, null]);
  assert.equal(resting.thorns[0]?.wait, 0);
});

test("the next beetle enters when the last one leaves its gate", () => {
  let state = active({ coming: 3 });
  const entered: number[] = [];
  for (let tick = 1; tick <= 12; tick++) {
    const { serial } = state;
    state = game.step(state, [null, null]);
    if (state.serial > serial) entered.push(tick);
  }
  // Wave one has only scouts, which need three ticks for each tile.
  assert.deepEqual(entered, [1, 4, 7]);
});
