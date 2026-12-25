import assert from "node:assert/strict";
import test from "node:test";
import { bots } from "../examples/tide-call/bot.ts";
import {
  type Choice,
  createTideCall,
  type Deal,
  defaultSeed,
  isSeed,
  type Rematch,
} from "../examples/tide-call/game.ts";
import { runTideCallMatch } from "../examples/tide-call/match.ts";
import { gameId, rulesRevision } from "../examples/tide-call/revision.ts";
import { acceptsCommand, simulate } from "../src/game.ts";
import { replayTrace } from "../src/testing/replay.ts";
import { createTraceRecorder } from "../src/testing/trace.ts";

const game = createTideCall(defaultSeed);

test("Tide Call revision 2 deals unique cards in a stable order", () => {
  assert.equal(gameId, "tide-call");
  assert.equal(rulesRevision, "2");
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
    rematch: [false, false],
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
    rematch: [false, false],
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

/** Play every round with the lowest cards and return each step. */
function finish(rules: typeof game, state: Deal) {
  const steps: { inputs: [Choice, Choice]; state: Deal }[] = [];
  while (state.winner === null) {
    const { dealId, round, hands } = state;
    const [left, right] = [hands[0][0], hands[1][0]];
    assert(left && right);
    const inputs: [Choice, Choice] = [
      { dealId, round, card: left },
      { dealId, round, card: right },
    ];
    state = rules.step(state, inputs);
    steps.push({ inputs, state });
  }
  return { state, steps };
}

test("a rematch needs both players and starts from a new private deal", () => {
  const start = game.initial();
  const { state: final, steps } = finish(game, start);
  const ask: Rematch = { dealId: final.dealId, rematch: true };
  // Nobody can ask before the last reveal, in any round.
  for (const state of [start, ...steps.slice(0, -1).map(step => step.state)]) {
    assert.equal(acceptsCommand(game, state, 0, ask), false);
    assert.deepEqual(game.step(state, [ask, ask]), state);
  }
  for (const slot of [0, 1]) {
    const before = structuredClone(final);
    const waiting = game.step(final, slot === 0 ? [ask, null] : [null, ask]);
    assert.deepEqual(final, before);
    assert.deepEqual(waiting, { ...final, rematch: [slot === 0, slot === 1] });
    // The same player cannot supply the second request.
    assert.equal(acceptsCommand(game, waiting, slot, ask), false);
    assert.deepEqual(game.step(waiting, slot === 0 ? [ask, null] : [null, ask]), waiting);
    assert.deepEqual(game.step(waiting, [null, null]), waiting);
    for (const viewer of [0, 1]) {
      const view = game.view(waiting, viewer);
      assert.deepEqual(view.rematch, waiting.rematch);
      assert.deepEqual(view.scores, final.scores);
      view.rematch[0] = view.rematch[1] = true;
      assert.deepEqual(waiting.rematch, [slot === 0, slot === 1]);
    }
    const next = game.step(waiting, slot === 0 ? [null, ask] : [ask, null]);
    assert.deepEqual(next, game.step(final, [ask, ask]));
    assert.notEqual(next.dealId, final.dealId);
    assert.notDeepEqual(next.hands, start.hands);
    assert.deepEqual(next, {
      ...start,
      match: 2,
      dealId: next.dealId,
      hands: next.hands,
    });
    assert.equal(new Set(next.hands.flat()).size, 10);
    for (const viewer of [0, 1]) {
      const view = game.view(next, viewer);
      assert.deepEqual(view.hand, next.hands[viewer]);
      assert.deepEqual(view.rematch, [false, false]);
      for (const secret of ["seed", "hands", "match"]) assert(!Object.hasOwn(view, secret));
      assert(!JSON.stringify(view).includes(defaultSeed));
    }
  }
});

test("commands from a finished match change nothing in the next one", () => {
  const { state: final, steps } = finish(game, game.initial());
  const ask: Rematch = { dealId: final.dealId, rematch: true };
  const next = game.step(final, [ask, ask]);
  const over = finish(game, next).state;
  for (const state of [next, over]) {
    const stale = [ask, ...steps.flatMap(step => step.inputs)];
    // Even a card that the player holds again stays with its old deal.
    for (const card of state.hands[0]) stale.push({ dealId: final.dealId, round: state.round, card });
    for (const command of stale) {
      for (const slot of [0, 1]) assert.equal(acceptsCommand(game, state, slot, command), false);
      assert.deepEqual(game.step(state, [command, command]), state);
    }
  }
  const { dealId } = final;
  for (const input of [
    { rematch: true },
    { dealId },
    { dealId, rematch: false },
    { dealId, rematch: 1 },
    { dealId: "x", rematch: true },
    { dealId, rematch: true, slot: 1 },
    { dealId, rematch: true, round: 5 },
    { dealId, rematch: true, round: 5, card: 1 },
    { dealId, round: 5, rematch: true },
    Object.assign(Object.create({ dealId }), { rematch: true, round: 5 }),
  ])
    assert.equal(game.accepts(input), false, JSON.stringify(input));
});

test("each rematch deals different cards and one trace replays them all", () => {
  for (const seed of [defaultSeed, "a", "b", "2"]) {
    const rules = createTideCall(seed);
    let state = rules.initial();
    const recorder = createTraceRecorder<Deal, Choice | Rematch>(gameId, rulesRevision, state);
    const deals = new Set<string>();
    const hands = new Set<string>();
    for (let match = 1; match <= 5; match++) {
      assert.equal(state.match, match);
      deals.add(state.dealId);
      hands.add(JSON.stringify(state.hands));
      const played = finish(rules, state);
      for (const step of played.steps) recorder.record(step.inputs, step.state);
      const ask: Rematch = { dealId: played.state.dealId, rematch: true };
      const waiting = rules.step(played.state, [null, ask]);
      recorder.record([null, ask], waiting);
      state = rules.step(waiting, [ask, null]);
      recorder.record([ask, null], state);
    }
    assert.equal(deals.size, 5);
    assert.equal(hands.size, 5);
    const copy = JSON.parse(JSON.stringify(recorder.snapshot()));
    assert.equal(replayTrace(createTideCall(seed), copy, rulesRevision).ok, true);
  }
});

test("a Tide Call bot plays a legal card and agrees to a rematch only when the rival asks", () => {
  let state = game.initial();
  for (let tick = 1; state.winner === null; tick++) {
    assert(tick <= 5);
    const inputs = bots.map((bot, slot) => bot(game.view(state, slot)));
    for (const [slot, input] of inputs.entries()) assert(input && acceptsCommand(game, state, slot, input));
    state = game.step(state, inputs);
  }
  for (const slot of [0, 1]) assert.equal(bots[slot]?.(game.view(state, slot)), null);
  const ask = { dealId: state.dealId, rematch: true } as const;
  state = game.step(state, [ask, null]);
  assert.equal(bots[0]?.(game.view(state, 0)), null);
  assert.deepEqual(bots[1]?.(game.view(state, 1)), ask);
});
