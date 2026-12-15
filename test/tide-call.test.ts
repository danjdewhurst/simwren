import assert from "node:assert/strict";
import test from "node:test";
import { createTideCall, defaultSeed, isSeed } from "../examples/tide-call/game.ts";
import { runTideCallMatch } from "../examples/tide-call/match.ts";
import { gameId, rulesRevision } from "../examples/tide-call/revision.ts";
import { acceptsCommand, simulate } from "../src/game.ts";
import { replayTrace } from "../src/testing/replay.ts";

const game = createTideCall(defaultSeed);

test("Tide Call revision 1 deals unique cards in a stable order", () => {
  assert.equal(gameId, "tide-call");
  assert.equal(rulesRevision, "1");
  assert.deepEqual(game.initial().hands, [
    [2, 4, 7, 10, 11],
    [3, 5, 6, 9, 14],
  ]);
  assert.equal(game.initial().dealId, "bbecef210ba22ec3808520b6a37f5b4baafd9eefadf4f20149cfcbe60b498e2e");
  for (const seed of ["A", "0_9-", "a".repeat(64), ...Array.from({ length: 100 }, (_, i) => String(i))]) {
    const state = createTideCall(seed).initial();
    assert.deepEqual(state, createTideCall(seed).initial());
    assert.deepEqual(
      state.hands.map(hand => hand.length),
      [5, 5],
    );
    const cards = new Set(state.hands.flat());
    assert.equal(cards.size, 10);
    for (const card of cards) assert.ok(Number.isInteger(card) && card >= 1 && card <= 15);
  }
  for (const seed of ["", "a".repeat(65), "a\n", "à", "a b", "a:b"])
    assert.throws(() => createTideCall(seed), RangeError);
  for (const seed of [null, [], 1, undefined]) assert.equal(isSeed(seed), false);
});

test("a choice stays private, cannot change after a step and reveals with the other card", () => {
  const state = game.initial();
  const { dealId } = state;
  const initial = structuredClone(state);
  const left = { dealId, round: 1, card: 11 };
  const right = { dealId, round: 1, card: 14 };
  const waiting = game.step(state, [left, null]);
  assert.deepEqual(state, initial);
  assert.deepEqual(game.view(waiting, 0), {
    dealId,
    round: 1,
    tide: "flood",
    hand: [2, 4, 7, 10, 11],
    pending: 11,
    actions: [],
    scores: [0, 0],
    last: null,
    winner: null,
  });
  const other = game.view(waiting, 1);
  assert.deepEqual(other, game.view(state, 1));
  assert.deepEqual(other, {
    dealId,
    round: 1,
    tide: "flood",
    hand: [3, 5, 6, 9, 14],
    pending: null,
    actions: [3, 5, 6, 9, 14].map(card => ({ dealId, round: 1, card })),
    scores: [0, 0],
    last: null,
    winner: null,
  });
  other.scores[0] = 5;
  other.hand.pop();
  assert.deepEqual(waiting, { ...initial, pending: [11, null] });
  assert.equal(acceptsCommand(game, waiting, 0, left), false);
  assert.deepEqual(game.step(waiting, [{ ...left, card: 7 }, null]), waiting);
  const revealed = game.step(waiting, [null, right]);
  assert.deepEqual(revealed, game.step(state, [left, right]));
  assert.deepEqual(revealed, game.step(game.step(state, [null, right]), [left, null]));
  assert.deepEqual(revealed.hands, [
    [2, 4, 7, 10],
    [3, 5, 6, 9],
  ]);
  for (const slot of [0, 1]) {
    const view = game.view(revealed, slot);
    assert.deepEqual(view.last, { round: 1, cards: [11, 14], winner: 1 });
    assert.deepEqual(view.scores, [0, 1]);
    assert.equal(view.tide, "ebb");
    assert.equal(view.pending, null);
    assert.equal(view.actions.length, 4);
  }
  assert.deepEqual(game.step(revealed, [left, right]), revealed);
  assert.equal(acceptsCommand(game, revealed, 0, { ...left, card: 7 }), false);
  assert.equal(acceptsCommand(game, revealed, 0, { ...left, round: 2 }), false);
});

test("wrong slots, stale deals, hidden cards and malformed choices cannot enter the simulation", () => {
  const state = game.initial();
  const choice = { dealId: state.dealId, round: 1, card: 11 };
  for (const input of [
    null,
    1,
    [],
    {},
    { ...choice, slot: 0 },
    { ...choice, dealId: "x" },
    { ...choice, card: "11" },
    { ...choice, round: 0 },
    { ...choice, round: 6 },
    { ...choice, round: 1.5 },
    ...[0, 16, 1.5, NaN].map(card => ({ ...choice, card })),
  ]) {
    assert.equal(game.accepts(input), false);
  }
  assert.equal(acceptsCommand(game, state, 1, choice), false);
  for (const input of [
    { ...choice, card: 1 },
    { ...choice, card: 14 },
    { ...choice, round: 2 },
    { ...choice, dealId: createTideCall("reef").initial().dealId },
  ]) {
    assert.equal(game.accepts(input), true);
    assert.throws(() => simulate(game, [[input, null]]), /slot 0/);
    assert.deepEqual(game.step(state, [input, null]), state);
  }
});

test("a 2–2 tie resolves on the fifth flood and the final deal never advances", () => {
  const { summary, trace, result } = runTideCallMatch("port");
  assert.deepEqual(
    trace.steps.map(step => step.expectedState.scores),
    [
      [0, 1],
      [0, 2],
      [1, 2],
      [2, 2],
      [3, 2],
    ],
  );
  assert.deepEqual(summary, {
    ok: true,
    repeatable: true,
    seed: "port",
    ticks: 5,
    scores: [3, 2],
    winner: 0,
  });
  const final = result.state;
  const rules = createTideCall("port");
  for (const slot of [0, 1]) {
    const view = rules.view(final, slot);
    assert.equal(view.round, 5);
    assert.equal(view.winner, 0);
    assert.deepEqual(view.last, { round: 5, cards: [10, 9], winner: 0 });
    assert.deepEqual(view.actions, []);
    assert.deepEqual(view.hand, []);
  }
  const fifth = trace.steps[4];
  assert.ok(fifth);
  const later = rules.step(final, fifth.inputs);
  assert.deepEqual(later, final);
  assert.notEqual(later, final);
  assert.equal(runTideCallMatch("port", 4).summary.ok, false);
});

test("bot matches finish all rounds and replay every step from a private trace", () => {
  for (const seed of [defaultSeed, "reef", "starboard", "1", "2", "3"]) {
    const rules = createTideCall(seed);
    const { summary, trace } = runTideCallMatch(seed);
    assert.equal(summary.ok, true);
    assert.equal(summary.ticks, 5);
    assert.equal(summary.winner, summary.scores[0] >= 3 ? 0 : 1);
    assert.deepEqual(trace, runTideCallMatch(seed).trace);
    const copy = JSON.parse(JSON.stringify(trace));
    const replay = replayTrace(rules, copy, rulesRevision);
    assert.equal(replay.ok, true);
    assert.deepEqual(copy, trace);
    for (const [index, step] of trace.steps.entries()) {
      assert.equal(step.expectedState.winner === null, index < 4);
      assert.equal(step.expectedState.scores[0] + step.expectedState.scores[1], index + 1);
    }
  }
});
