import assert from "node:assert/strict";
import test from "node:test";
import { game as burrowGame } from "../examples/burrow/game.ts";
import { gathererBot, travellerBot } from "../examples/burrow/match.ts";
import { createTideCall, type View } from "../examples/tide-call/game.ts";
import type { Game, PrivateGame } from "../src/game.ts";
import { defineProject } from "../src/project.ts";

interface State {
  coins: number[];
  tick: number;
}
type Give = { give: number };

// Each player starts with five coins and can pass some to the other player.
const game: Game<State, Give> = {
  slots: 2,
  tickMs: 100,
  initial: () => ({ coins: [5, 5], tick: 0 }),
  accepts: (value): value is Give =>
    typeof value === "object" &&
    value !== null &&
    "give" in value &&
    Number.isSafeInteger(value.give) &&
    (value.give as number) > 0,
  legal: (state, slot, { give }) => give <= (state.coins[slot] ?? 0),
  step(state, inputs) {
    const coins = [...state.coins];
    for (const [slot, input] of inputs.entries()) {
      coins[slot] = (coins[slot] ?? 0) - (input?.give ?? 0);
      coins[1 - slot] = (coins[1 - slot] ?? 0) + (input?.give ?? 0);
    }
    return { coins, tick: state.tick + 1 };
  },
};
const settings = {
  gameId: "coins",
  rulesRevision: "1",
  bots: [() => ({ give: 1 }), () => ({ give: 1 })],
  maxTicks: 20,
  done: (state: State) => state.tick === 20,
  invariant: (state: State) =>
    state.coins.every(count => count >= 0) && (state.coins[0] ?? 0) + (state.coins[1] ?? 0) === 10
      ? undefined
      : "Coins must stay at 10 in total with none below zero",
};

function failure(rules: Partial<Game<State, Give>>, options = {}) {
  const result = defineProject({ ...game, ...rules }, { ...settings, ...options }).fuzz();
  assert(!result.ok, "Expected a defect");
  return result;
}

test("sound rules pass every run and give the same report for the same seed", () => {
  const project = defineProject(game, settings);
  const result = project.fuzz({ runs: 40, seed: 3 });
  assert.deepEqual(result, { ok: true, gameId: "coins", seed: 3, runs: 40, ticks: 800, finished: 40 });
  assert.deepEqual(project.fuzz({ runs: 40, seed: 3 }), result);
});

test("an altered command finds a missing bound that the bots never reach", () => {
  const accepts = (value: unknown): value is Give =>
    typeof value === "object" && value !== null && "give" in value && Number.isSafeInteger(value.give);
  const project = defineProject({ ...game, accepts }, settings);
  assert(project.playtest().summary.ok);

  const result = project.fuzz();
  assert(!result.ok);
  // A large negative gift leaves the total at 10 but puts the other player in debt.
  const [input] = (result.inputs as (Give | null)[]).filter(entry => entry !== null);
  assert(input && input.give < 0);
  assert.equal(result.code, "assertion");
  assert.equal(result.reason, "Coins must stay at 10 in total with none below zero");

  // The trace stores the failing state, so retest and replay both work on it.
  assert.equal(result.trace?.steps.length, result.tick);
  assert.deepEqual(result.trace?.steps.at(-1)?.inputs, result.inputs);
  assert(project.replay(result.trace).ok);
  const retest = project.retest(result.trace);
  assert(!retest.ok && retest.code === "assertion");
  assert.equal(retest.tick, result.tick);
  const fixed = defineProject(game, settings).retest(result.trace);
  assert(!fixed.ok && fixed.code === "input", "The fixed rules refuse the command");
});

test("a late failure shrinks to the commands that cause it", () => {
  // Defect: three gifts in a row from slot 1 duplicate a coin.
  interface Streak extends State {
    streak: number;
  }
  const streaks: Game<Streak, Give> = {
    ...game,
    initial: () => ({ ...game.initial(), streak: 0 }),
    step(state, inputs) {
      const next = game.step(state, inputs);
      const streak = inputs[1] ? state.streak + 1 : 0;
      if (streak === 3) next.coins[0] = (next.coins[0] ?? 0) + 1;
      return { ...next, streak };
    },
  };
  const wait = (_: unknown, tick: number) => (tick > 12 ? { give: 1 } : null);
  const result = defineProject(streaks, { ...settings, bots: [wait, wait] }).fuzz({ seed: 2 });
  assert(!result.ok);
  assert(result.foundAt > 3);
  assert.equal(result.tick, 3);
  assert(result.trace?.steps.length === 3);
  assert(result.trace.steps.every(step => step.inputs[0] === null && step.inputs[1] !== null));
});

test("exceptions name the callback and keep the command that caused them", () => {
  const accepts = failure({
    accepts: (value): value is Give => (value as { give: { toFixed(): string } }).give.toFixed() !== "",
  });
  assert.equal(accepts.code, "exception");
  assert.match(accepts.reason, /^accepts or legal for slot \d threw: /);
  assert.equal(accepts.tick, 1);
  assert.equal(accepts.trace?.steps.length, 0);
  assert.equal((accepts.inputs as unknown[]).filter(input => input !== null).length, 1);

  const step = failure({
    step(state, inputs) {
      if (inputs.every(input => input === null)) throw new Error("No commands");
      return game.step(state, inputs);
    },
  });
  assert.equal(step.reason, "step threw: No commands");
  assert.deepEqual(step.inputs, [null, null]);
  assert.equal(step.trace?.steps.length, 0);
});

test("edits, hidden state and values that JSON cannot store each have a code", () => {
  const edit = failure({
    step(state, inputs) {
      const next = game.step(state, inputs);
      if (!inputs[0]) state.tick = 99;
      return next;
    },
  });
  assert.equal(edit.code, "mutation");
  assert.equal(edit.reason, "step changed the existing state at $.tick");

  let calls = 0;
  const hidden = failure({ step: (state, inputs) => ({ ...game.step(state, inputs), tick: ++calls }) });
  assert.equal(hidden.code, "repeatability");
  assert.match(hidden.reason, /\$\.tick$/);

  const number = failure({
    step: (state, inputs) => ({ ...game.step(state, inputs), tick: inputs[0] ? state.tick + 1 : NaN }),
  });
  assert.equal(number.code, "state");
  assert.match(number.reason, /not JSON at \$\.tick/);
  assert.deepEqual(number.inputs, [null, null]);
});

test("a private view failure and an initial state failure are reported", () => {
  const secret: PrivateGame<State, Give, number> = {
    ...game,
    view(state, slot) {
      if (state.coins[slot] === 0) throw new Error("Empty purse");
      return state.coins[slot] ?? 0;
    },
  };
  const giveAll = (coins: number) => (coins > 0 ? { give: coins } : null);
  const view = defineProject(secret, { ...settings, bots: [giveAll, () => null] }).fuzz();
  assert(!view.ok);
  assert.match(view.reason, /^view for slot \d threw: Empty purse$/);
  assert.equal(view.trace?.steps.length, 1);

  const start = failure({ initial: () => ({ coins: [5, 6], tick: 0 }) });
  assert.deepEqual([start.code, start.tick, start.inputs], ["assertion", 0, null]);
});

test("a bot that fails off its route and a route check do not count as defects", () => {
  const bots = [
    (state: State, tick: number) => {
      if (state.tick !== tick - 1 || state.coins[0] !== 5) throw new Error("Off route");
      return { give: 1 };
    },
    () => ({ give: 99 }),
  ];
  const check = (state: State) => (state.coins[0] === 5 ? undefined : "The route needs five coins");
  assert(defineProject(game, { ...settings, bots, check }).fuzz().ok);
});

test("playtest and retest run the invariant before the project check", () => {
  const calls: string[] = [];
  const project = defineProject(game, {
    ...settings,
    maxTicks: 0,
    done: () => true,
    invariant: () => void calls.push("invariant"),
    check: () => void calls.push("check"),
  });
  const { trace } = project.playtest();
  project.retest(trace);
  assert.deepEqual(calls, ["invariant", "check", "invariant", "check"]);
  const broken = defineProject(game, { ...settings, invariant: () => "Broken" }).playtest();
  assert(!broken.result.ok && broken.result.reason === "Broken");
});

test("an invariant-only retest accepts a fix that leaves the bot route", () => {
  // The defect gives a coin away for free. The check describes the bots' route: slot 0 gives one each tick.
  const defect: Game<State, Give> = {
    ...game,
    step(state, inputs) {
      const next = game.step(state, inputs);
      if (!inputs[0]) next.coins[0] = (next.coins[0] ?? 0) + 1;
      return next;
    },
  };
  const routed = {
    ...settings,
    check: (state: State) => (state.coins[0] === 5 - state.tick ? undefined : "Off the route"),
  };
  const broken = defineProject(defect, routed);
  const { trace } = failure({ step: defect.step }, routed);
  const before = broken.retestInvariant(trace);
  assert(!before.ok && before.code === "assertion");
  assert.match(before.reason, /^Coins must stay at 10/);

  const fixed = defineProject(game, routed);
  const route = fixed.retest(trace);
  assert(!route.ok && route.code === "assertion" && route.reason === "Off the route");
  assert.deepEqual(fixed.retestInvariant(trace), { ok: true, ticks: trace?.steps.length });

  // A completion retest skips the same check and still needs an end.
  const stalled = fixed.retestInvariant(trace, { requireDone: true });
  assert(!stalled.ok && stalled.code === "incomplete");
  const ended = defineProject(game, { ...routed, done: () => true });
  assert.deepEqual(ended.retestInvariant(trace, { requireDone: true }), { ok: true, ticks: 0 });

  const unguarded = defineProject(game, { ...routed, invariant: undefined });
  for (const requireDone of [false, true])
    assert.deepEqual(unguarded.retestInvariant(trace, { requireDone }), {
      ok: false,
      code: "config",
      reason: "The project has no check or invariant callback.",
    });
  assert.throws(() => fixed.retestInvariant({ ...trace, gameId: "other" }), RangeError);
});

test("invalid runs, seeds and bot counts throw", () => {
  const project = defineProject(game, settings);
  for (const runs of [0, 1.5, 100_001, NaN]) assert.throws(() => project.fuzz({ runs }), RangeError);
  for (const seed of [-1, 2 ** 32, 0.5]) assert.throws(() => project.fuzz({ seed }), RangeError);
  assert.throws(() => defineProject(game, { ...settings, bots: [] }).fuzz(), RangeError);
});

test("the templates and example games survive altered commands", async () => {
  const quiet = { runs: 30, seed: 11 };
  for (const genre of ["platformer", "rpg", "shooter", "survival"]) {
    const template = await import(`../templates/arcade/${genre}/game.ts`);
    const result = defineProject(template.game as Game<unknown, unknown>, {
      gameId: genre,
      rulesRevision: "1",
      bots: [(_, tick) => template.solution[tick - 1] ?? null],
      maxTicks: 40,
      done: () => false,
      commands: () => template.moves,
    }).fuzz(quiet);
    assert(result.ok, `${genre}: ${JSON.stringify(result)}`);
    // The solutions never send every move, but the list does.
    for (const move of template.moves)
      assert((result.commands?.[move]?.accepted ?? 0) > 0, `${genre} never accepted ${move}`);
  }
  const again = ({ winner, dealId }: View) => (winner === null ? null : { dealId, rematch: true as const });
  let matches = 1;
  const cards = defineProject(createTideCall("fuzz"), {
    gameId: "tide-call",
    rulesRevision: "2",
    bots: [view => view.actions[0] ?? again(view), view => view.actions.at(-1) ?? again(view)],
    maxTicks: 30,
    done: () => false,
    invariant({ hands, scores, match }) {
      matches = Math.max(matches, match);
      return hands[0].length === hands[1].length && scores[0] + scores[1] <= 5
        ? undefined
        : "Each round uses one card from each hand and scores at most one point";
    },
  }).fuzz(quiet);
  assert(cards.ok, JSON.stringify(cards));
  assert(matches > 1, "The runs must reach a rematch");
  const burrow = defineProject(burrowGame, {
    gameId: "burrow",
    rulesRevision: "1",
    bots: [travellerBot, gathererBot],
    maxTicks: 120,
    done: () => false,
    invariant: ({ scores, collected }) =>
      scores.reduce((a, b) => a + b, 0) >= collected.length ? undefined : "A collected seed must score",
  }).fuzz({ ...quiet, runs: 15 });
  assert(burrow.ok, JSON.stringify(burrow));
});

test("an invalid or failing initial state gives a report without a trace", () => {
  const invalid = failure({ initial: () => ({ coins: [5, NaN], tick: 0 }) });
  assert.deepEqual(
    [invalid.code, invalid.source, invalid.tick, invalid.trace],
    ["state", "initial", 0, null],
  );
  assert.match(invalid.reason, /\$\.coins\[1\]/);
  const thrown = failure({
    initial() {
      throw new Error("No deck");
    },
  });
  assert.deepEqual([thrown.reason, thrown.trace], ["initial threw: No deck", null]);
});

test("rules that edit data shared by initial cannot change the start of later matches", () => {
  let calls = 0;
  function project() {
    const coins = [5, 5];
    return defineProject(
      {
        ...game,
        initial() {
          calls++;
          return { coins, tick: 0 };
        },
        step(state, inputs) {
          // Defect: a copy of the state still holds the shared coins.
          const next = { ...state, tick: state.tick + 1 };
          for (const [slot, input] of inputs.entries())
            if (input && state.tick > 1) next.coins[slot] = (next.coins[slot] ?? 0) - input.give;
          return next;
        },
      },
      settings,
    );
  }
  const shared = project();
  const first = shared.fuzz();
  assert(!first.ok && first.trace);
  assert.deepEqual([first.code, first.source], ["mutation", "step"]);
  assert.deepEqual(first.trace.initialState, { coins: [5, 5], tick: 0 });
  assert.deepEqual(first.trace.steps.at(-1)?.expectedState.coins, [5, 5]);
  // A new process replays the match. The same process gives the same report again.
  assert(project().replay(first.trace).ok);
  calls = 0;
  assert.deepEqual(shared.fuzz(), first);
  assert.equal(calls, 1);
});

test("rules that edit data shared by a later round cannot change the recorded states", () => {
  function project() {
    const coins = [5, 5];
    const initial = () => ({ coins, tick: 0 });
    return defineProject(
      {
        ...game,
        initial,
        step(state, inputs) {
          const tick = state.tick + 1;
          // A new round returns the shared coins.
          if (tick === 2) return { ...initial(), tick };
          const next = { ...state, tick };
          // Defect: a copy of the state still holds the shared coins.
          for (const [slot, input] of inputs.entries())
            if (input && tick > 2) next.coins[slot] = (next.coins[slot] ?? 0) - input.give;
          return next;
        },
      },
      settings,
    );
  }
  const shared = project();
  const first = shared.fuzz();
  assert(!first.ok && first.trace);
  assert.deepEqual([first.code, first.source], ["mutation", "step"]);
  for (const { expectedState } of first.trace.steps) assert.deepEqual(expectedState.coins, [5, 5]);
  assert(project().replay(first.trace).ok);
  assert.deepEqual(shared.fuzz(), first);
});

test("a step that breaks data shared by initial still gives a report", () => {
  const project = () => {
    const shared: Record<string, unknown> = {};
    const initial = () => ({ coins: [5, 5], tick: 0, shared });
    return defineProject<ReturnType<typeof initial>, Give>(
      {
        ...game,
        initial,
        step(state) {
          if (state.tick === 1) shared.self = shared;
          return { ...initial(), shared: state.tick === 1 ? {} : shared, tick: state.tick + 1 };
        },
      },
      { ...settings, invariant: undefined, done: () => false },
    );
  };
  const result = project().fuzz();
  assert(!result.ok && result.trace);
  assert.deepEqual([result.code, result.source, result.tick], ["mutation", "step", 2]);
  // The recorded states come from before the edit.
  for (const { expectedState } of result.trace.steps)
    assert.deepEqual((expectedState as unknown as { shared: unknown }).shared, {});
});

test("a step that reuses its result object cannot hide a defect", () => {
  // Both calls return the same object, so the second call overwrites the first result.
  const counter = { coins: [5, 5], tick: 0 };
  const unstable = failure({
    step: () => {
      counter.tick++;
      return counter;
    },
  });
  assert.deepEqual([unstable.code, unstable.source, unstable.tick], ["repeatability", "step", 1]);
  // Equal results still edit the state that the room holds from the tick before.
  const buffer = { coins: [5, 5], tick: 0 };
  const reused = failure({ step: state => Object.assign(buffer, { tick: state.tick + 1 }) });
  assert.deepEqual([reused.code, reused.source, reused.tick], ["mutation", "step", 2]);
  assert.match(reused.reason, /earlier state/);
});

test("a shorter match with another failure from the same callback does not replace the first", () => {
  // Without the gift from slot 0, the same invariant reports a different problem.
  const project = defineProject(game, {
    ...settings,
    bots: [() => ({ give: 1 }), () => null],
    invariant: ({ coins, tick }) =>
      tick < 3 ? undefined : coins[0] === 5 ? "Slot 0 never gave" : `Slot 0 has ${coins[0]} coins`,
  });
  for (let seed = 1; seed <= 8; seed++) {
    const result = project.fuzz({ seed });
    assert(!result.ok);
    const coins = result.trace?.steps.at(-1)?.expectedState.coins[0];
    assert.equal(result.reason, coins === 5 ? "Slot 0 never gave" : `Slot 0 has ${coins} coins`);
    if (result.reason !== "Slot 0 never gave") return;
  }
  assert.fail("No seed kept a gift");
});

test("the trace holds commands that normalizeInput changed exactly once", () => {
  const project = defineProject(
    { ...game, normalizeInput: ({ give }) => ({ give: give + 1 }) },
    {
      ...settings,
      bots: [(_, tick) => (tick > 4 ? { give: 1 } : null), () => null],
      invariant: ({ coins }) => (coins[0] === 5 ? undefined : "Slot 0 gave coins"),
    },
  );
  const result = project.fuzz({ seed: 4 });
  assert(!result.ok && result.trace);
  assert.equal(result.tick, 1);
  const last = result.trace.steps.at(-1);
  assert.deepEqual(last?.inputs, result.inputs);
  const moved = (slot: number) => (result.inputs as (Give | null)[])[slot]?.give ?? 0;
  assert.deepEqual(last?.expectedState.coins, [5 - moved(0) + moved(1), 5 + moved(0) - moved(1)]);
  assert(project.replay(result.trace).ok);

  const lossy = failure({ normalizeInput: () => ({ give: 1, note: undefined }) as Give });
  assert.deepEqual([lossy.code, lossy.source], ["state", "normalizeInput"]);
});

test("an edit by the rules cannot change the recorded match", () => {
  const cyclic = (value: object) => Object.assign(value, { self: value });
  const edits: ((state: State) => unknown)[] = [
    state => (state.tick = 99),
    cyclic,
    state => Object.assign(state, { tick: 1n }),
  ];
  for (const edit of edits) {
    const rules: Game<State, Give> = {
      ...game,
      step(state, inputs) {
        const next = game.step(state, inputs);
        if (state.tick === 2) edit(state);
        return next;
      },
    };
    const project = defineProject(rules, settings);
    const result = project.fuzz();
    assert(!result.ok && result.trace);
    assert.deepEqual([result.code, result.source, result.tick], ["mutation", "step", 3]);
    assert.deepEqual(
      [result.trace.initialState, ...result.trace.steps.map(step => step.expectedState)].map(
        state => state.tick,
      ),
      [0, 1, 2],
    );
    assert(project.replay(result.trace).ok);
  }

  const step = failure({
    step(state, inputs) {
      const next = game.step(state, inputs);
      for (const input of inputs) if (input) cyclic(input);
      return next;
    },
  });
  assert.deepEqual([step.code, step.reason], ["mutation", "step changed its inputs"]);
  const legal = failure({ legal: (_, __, input) => Boolean(cyclic(input)) });
  assert.equal(legal.code, "mutation");
  assert.match(legal.reason, /^accepts or legal for slot \d changed its input$/);
  // JSON text does not show an added function. The failure of a later slot must still give a report.
  const added = failure({
    legal(_, slot, input) {
      if (slot === 1) throw new Error("Slot 1 failed");
      return Boolean(Object.assign(input, { act() {} }));
    },
  });
  assert.equal(added.code, "mutation");
  assert.match(added.reason, /^accepts or legal for slot 0 changed its input$/);
  // accepts runs before normalizeInput. An edit counts even if it refuses the command.
  for (const answer of [true, false]) {
    const early = failure({
      accepts: (value): value is Give => Boolean(cyclic(value as Give)) && answer,
      normalizeInput: input => input,
    });
    assert.equal(early.code, "mutation");
    assert.match(early.source, /^accepts or legal for slot \d$/);
  }
  // The rules cannot reach an accepted command through an object they kept.
  const kept: Give[] = [];
  const later = failure({
    legal(state, slot, input) {
      if (slot === 1) {
        for (const old of kept) Object.assign(old, { act() {} });
        throw new Error("Slot 1 failed");
      }
      kept.push(input);
      return game.legal?.(state, slot, input) ?? true;
    },
  });
  assert.deepEqual(
    [later.code, later.reason],
    ["exception", "accepts or legal for slot 1 threw: Slot 1 failed"],
  );
  // The report stays printable, with the command as the player sent it.
  for (const { inputs } of [step, legal]) assert.doesNotMatch(JSON.stringify(inputs), /self/);
});

test("unusual values from the rules still give a report", () => {
  const textless = failure({
    step() {
      throw Object.create(null);
    },
  });
  assert.deepEqual([textless.code, textless.reason], ["exception", "step threw: a value without text"]);

  let calls = 0;
  const getter = failure({
    step(state, inputs) {
      const next = game.step(state, inputs);
      if (++calls % 2) return next;
      return Object.defineProperty(next, "tick", {
        enumerable: true,
        get() {
          throw new Error("No tick");
        },
      });
    },
  });
  assert.deepEqual([getter.code, getter.source], ["state", "step"]);

  let repeats = 0;
  const second = failure({
    step(state, inputs) {
      if (++repeats % 2 === 0) for (const input of inputs) if (input) input.give = 9;
      return game.step(
        state,
        inputs.map(input => input && { give: 1 }),
      );
    },
  });
  assert.deepEqual([second.code, second.reason], ["mutation", "step changed its inputs"]);

  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  const revoked = failure({
    step(state, inputs) {
      const next = game.step(state, inputs);
      for (const input of inputs) if (input) Object.assign(input, { proxy });
      return next;
    },
  });
  assert.deepEqual([revoked.code, revoked.reason], ["mutation", "step changed its inputs"]);
  const start = failure({ initial: () => proxy as State });
  assert.deepEqual([start.code, start.source, start.trace], ["state", "initial", null]);

  const untyped = failure({}, { invariant: () => false });
  assert.deepEqual([untyped.code, untyped.reason], ["assertion", "false"]);
});

test("a bot that later edits its command cannot break the search", () => {
  const shared: { give: number; self?: unknown } = { give: 1 };
  const bot = (_: State, tick: number) => {
    if (tick === 1) delete shared.self;
    if (tick === 5) shared.self = shared;
    return shared;
  };
  const project = defineProject(game, { ...settings, bots: [bot, bot] });
  assert(project.fuzz({ runs: 40 }).ok);
});

test("a normalized command that JSON cannot store is a defect even if accepts would refuse it", () => {
  const cycle: { give: number; self?: unknown } = { give: 1 };
  cycle.self = cycle;
  for (const command of [{ give: NaN }, { give: 1n }, cycle, { give: 1, act() {} }]) {
    const result = failure({ normalizeInput: () => command as unknown as Give });
    assert.deepEqual([result.code, result.source, result.tick], ["state", "normalizeInput", 1]);
    assert.doesNotThrow(() => JSON.stringify(result));
  }
});

test("a failure that happens only once keeps its original match", () => {
  let calls = 0;
  const result = failure({
    step(state, inputs) {
      const next = game.step(state, inputs);
      return ++calls === 13 ? { ...next, tick: -1 } : next;
    },
  });
  assert.equal(result.code, "repeatability");
  assert.deepEqual([result.tick, result.foundAt, result.trace?.steps.length], [7, 7, 6]);
  assert(result.trace?.steps.every(({ expectedState }, index) => expectedState.tick === index + 1));
});

test("a view that fails only on the final state is found", () => {
  const last: PrivateGame<State, Give, number> = {
    ...game,
    view({ tick }) {
      if (tick === 4) throw new Error("No result view");
      return tick;
    },
  };
  // Cover the end of the match and the last permitted tick.
  for (const done of [(state: State) => state.tick === 4, () => false]) {
    const result = defineProject(last, {
      ...settings,
      bots: [() => null, () => null],
      maxTicks: 4,
      done,
    }).fuzz();
    assert(!result.ok);
    assert.deepEqual([result.reason, result.tick], ["view for slot 0 threw: No result view", 4]);
    assert.equal(result.trace?.steps.length, 4);
  }
});

test("the search for a shorter match stops at its limit", () => {
  let matches = 0;
  // Only the whole match fails. Without a limit the search would try more than 420 shorter ones.
  const length = 210;
  const result = failure(
    {},
    {
      bots: [() => null, () => null],
      maxTicks: length,
      done: () => false,
      invariant({ tick }: State) {
        if (tick === 0) matches++;
        return tick === length ? "Too long" : undefined;
      },
    },
  );
  assert.equal(result.tick, length);
  // The match that failed first, and 400 shorter ones.
  assert.equal(matches, 401);
});

type Shop = "work" | { buy: number } | { refund: number };
interface Till {
  coins: number;
  goods: number;
}
/** The only bot works. A refund without goods is a defect that no bot command resembles. */
const shop: Game<Till, Shop> = {
  slots: 1,
  tickMs: 100,
  initial: () => ({ coins: 0, goods: 0 }),
  accepts: (value): value is Shop =>
    value === "work" ||
    (typeof value === "object" &&
      value !== null &&
      (("buy" in value && value.buy === 1) || ("refund" in value && value.refund === 1))),
  step(state, [move]) {
    if (!move) return state;
    if (move === "work") return { ...state, coins: state.coins + 1 };
    return "buy" in move
      ? { coins: state.coins - 1, goods: state.goods + 1 }
      : { coins: state.coins + 1, goods: state.goods - 1 };
  },
  legal: (state, _slot, move) => typeof move === "string" || !("buy" in move) || state.coins > 0,
};
const till = {
  gameId: "shop",
  rulesRevision: "1",
  bots: [() => "work" as const],
  maxTicks: 20,
  done: () => false,
  invariant: ({ goods }: Till) => (goods < 0 ? "Goods fell below zero" : undefined),
};

test("listed commands find a defect in an action that no bot uses", () => {
  const silent = defineProject(shop, till).fuzz();
  assert(silent.ok);
  assert.deepEqual(Object.keys(silent), ["ok", "gameId", "seed", "runs", "ticks", "finished"]);
  const project = defineProject(shop, { ...till, commands: () => ["work", { buy: 1 }, { refund: 1 }] });
  const result = project.fuzz();
  assert(!result.ok);
  assert.deepEqual(
    [result.code, result.reason, result.tick, result.inputs],
    ["assertion", "Goods fell below zero", 1, [{ refund: 1 }]],
  );
  assert.deepEqual(project.fuzz(), result);
});

test("a success counts each command by label", () => {
  const sent = new Map<string, number>();
  const legal = shop.legal as NonNullable<typeof shop.legal>;
  const rules: typeof shop = {
    ...shop,
    legal(state, slot, move) {
      if (typeof move === "object" && "refund" in move) return false;
      const ok = legal(state, slot, move);
      const key = JSON.stringify([typeof move === "string" ? move : Object.keys(move).join(), ok]);
      sent.set(key, (sent.get(key) ?? 0) + 1);
      return ok;
    },
  };
  const slots = new Set<number>();
  const project = defineProject(rules, {
    ...till,
    commands(view, slot) {
      slots.add(slot);
      // The view is a copy, so an edit here is harmless.
      view.coins = -99;
      return ["work", { buy: 1 }, { refund: 1 }];
    },
  });
  const result = project.fuzz();
  assert(result.ok && result.commands, JSON.stringify(result));
  assert.deepEqual([...slots], [0]);
  const { work, buy, refund } = result.commands;
  assert.deepEqual(work, { accepted: sent.get('["work",true]'), refused: 0 });
  assert.deepEqual(buy, { accepted: sent.get('["buy",true]'), refused: sent.get('["buy",false]') });
  assert(refund && refund.accepted === 0 && refund.refused > 0);
  assert.equal(result.commandsTruncated, undefined);
  assert.deepEqual(project.fuzz(), result);
});

/** Send one fixed command from the bot, so its label must appear. */
function labels(command: unknown, commands: (view: Till) => readonly unknown[] = () => []) {
  const result = defineProject(shop as Game<Till, unknown>, {
    ...till,
    bots: [() => command],
    commands,
  }).fuzz({ runs: 20 });
  assert(result.ok && result.commands, JSON.stringify(result));
  return result;
}

test("labels use the text, sorted keys or JSON type of a command", () => {
  for (const [command, label] of [
    ["x".repeat(70), "x".repeat(64)],
    [{ take: 1, match: "a", step: 2 }, "match,step,take"],
    [{}, ""],
    [[1], "array"],
    [7, "number"],
    [true, "boolean"],
    ["__proto__", "__proto__"],
  ] as const) {
    const { commands = {} } = labels(command);
    assert(Object.hasOwn(commands, label), label);
    assert((commands[label]?.refused ?? 0) > 0, label);
    assert.equal(commands[label]?.accepted, 0);
  }
});

test("a list is read to 1000 items and a report keeps 50 labels", () => {
  const names = (length: number) => Array.from({ length }, (_, index) => `move ${index}`);
  const many = labels("work", () => names(60));
  assert.equal(Object.keys(many.commands ?? {}).length, 50);
  assert.equal(many.commandsTruncated, true);
  // Item 1001 cannot be stored, so reading it would fail.
  const long = labels("work", () => [...Array<string>(1000).fill("rest"), NaN]);
  assert((long.commands?.rest?.refused ?? 0) > 0);
  assert.equal(long.commandsTruncated, undefined);
  // Null means no command and an empty list leaves the pool in use.
  assert.equal(labels("work", () => [null]).commands?.null, undefined);
  assert((labels("work").commands?.work?.accepted ?? 0) > 0);
});

test("a faulty command list is reported and keeps the match that led to it", () => {
  const cases: [(view: Till) => unknown, string, RegExp][] = [
    [() => ["work", { buy: NaN }], "state", /command list is not JSON at \$\[1\]\.buy/],
    [() => [undefined], "state", /command list is not JSON at \$\[0\]/],
    [() => "work", "state", /did not return an array/],
    [
      view => {
        if (view.coins > 2) throw new Error("No stock");
        return ["work"];
      },
      "exception",
      /^commands threw: No stock$/,
    ],
  ];
  for (const [commands, code, reason] of cases) {
    const result = defineProject(shop, { ...till, commands: commands as () => Shop[] }).fuzz();
    assert(!result.ok);
    assert.deepEqual([result.code, result.source], [code, "commands"]);
    assert.match(result.reason, reason);
    // A shorter match cannot repeat this defect, so the trace holds the original one.
    assert.equal(result.tick, result.foundAt);
    assert.equal(result.trace?.steps.length, result.tick - 1);
  }
});

test("a private game lists commands from the view of each player", () => {
  const seen: unknown[] = [];
  const cards = defineProject(createTideCall("fuzz"), {
    gameId: "tide-call",
    rulesRevision: "2",
    bots: [() => null, () => null],
    maxTicks: 10,
    done: () => false,
    commands(view) {
      seen.push(view);
      return view.actions;
    },
  }).fuzz({ runs: 20 });
  assert(cards.ok && cards.commands, JSON.stringify(cards));
  assert(seen.length > 0 && seen.every(view => !Object.hasOwn(view as object, "hands")));
  assert(Object.values(cards.commands).some(({ accepted }) => accepted > 0));
});

test("rules that keep a command outside the state fail although initial clears it", () => {
  const held: number[] = [0, 0];
  const walk: Game<{ x: number[] }, number> = {
    slots: 2,
    tickMs: 100,
    initial() {
      held.fill(0);
      return { x: [0, 0] };
    },
    accepts: (value): value is number => value === 0 || value === 1,
    step(state, inputs) {
      for (const [slot, input] of inputs.entries()) if (input !== null) held[slot] = input;
      return { x: state.x.map((x, slot) => x + (held[slot] ?? 0)) };
    },
  };
  const identity = { gameId: "walk", rulesRevision: "1", maxTicks: 10 };
  const project = defineProject(walk, {
    ...identity,
    bots: [(_, tick) => (tick === 3 ? 1 : null), () => null],
    done: () => false,
  });
  const { summary } = project.playtest();
  assert.deepEqual([summary.repeatable, summary.divergence?.path], [false, "$.x[0]"]);
  const result = project.fuzz();
  assert(!result.ok);
  assert.deepEqual([result.code, result.source], ["repeatability", "step"]);
  assert.match(result.reason, /when it ran again after later ticks at \$\.x\[\d\]$/);
  // The later ticks caused the difference, so the trace holds the whole match.
  assert.equal(result.trace?.steps.length, 10);
  assert.deepEqual(result.trace.steps[result.tick - 1]?.inputs, result.inputs);

  // A recorded null is a state, not a missing one.
  const blank: Game<number | null, number> = {
    slots: 2,
    tickMs: 100,
    initial: () => 0,
    accepts: walk.accepts,
    step: state => (state === 0 ? null : 1),
  };
  const nulls = defineProject(blank, { ...identity, bots: [() => null, () => null], done: s => s === 1 });
  assert.deepEqual(nulls.playtest().summary, { ok: true, gameId: "walk", ticks: 2, repeatable: true });

  // A cache of pure results is not hidden state.
  const cache = new Map<string, State>();
  const cached: Game<State, Give> = {
    ...game,
    step(state, inputs) {
      const key = JSON.stringify([state, inputs]);
      const next = cache.get(key) ?? game.step(state, inputs);
      cache.set(key, structuredClone(next));
      return structuredClone(next);
    },
  };
  const pure = defineProject(cached, settings);
  assert(pure.playtest().summary.ok && pure.fuzz().ok);
});

test("a state that holds one object in two places fails only if the rules edit it", () => {
  interface Wall {
    hits: number;
    wall: { hp: number }[];
  }
  const siege: Game<Wall, number> = {
    slots: 1,
    tickMs: 100,
    initial: () => ({ hits: 0, wall: Array(4).fill({ hp: 30 }) }),
    accepts: (value): value is number => [0, 1, 2, 3].includes(value as number),
    step(state, [target]) {
      const next = structuredClone(state);
      const cell = next.wall[target ?? -1];
      if (cell) {
        cell.hp--;
        next.hits++;
      }
      return next;
    },
  };
  const options = {
    gameId: "siege",
    rulesRevision: "1",
    // The first hit comes late, so the shared cells must survive some steps.
    bots: [(_: Wall, tick: number) => (tick > 3 ? 1 : null)],
    maxTicks: 10,
    done: () => false,
    commands: () => [0, 1, 2, 3],
  };
  const result = defineProject(siege, options).fuzz();
  assert(!result.ok);
  assert.deepEqual([result.code, result.source], ["state", "step"]);
  assert.match(result.reason, /than for its JSON copy at \$\.wall\[\d\]\.hp\. The state holds one object/);

  const fresh: typeof siege = {
    ...siege,
    step: ({ hits, wall }, [target]) => ({
      hits: hits + (typeof target === "number" ? 1 : 0),
      wall: wall.map((cell, index) => (index === target ? { hp: cell.hp - 1 } : cell)),
    }),
  };
  assert(defineProject(fresh, options).fuzz().ok);
});

test("fuzz plays on after the end without the invariant and leaves those ticks out of its totals", () => {
  const words = ["moon", "tide"];
  let restarts = 0;
  const rounds: Game<{ round: number }, "next" | "restart"> = {
    slots: 1,
    tickMs: 100,
    initial: () => ({ round: 0 }),
    accepts: (value): value is "next" | "restart" => value === "next" || value === "restart",
    legal: ({ round }, _, move) => (move === "restart") === (round === 2),
    step(state, [move]) {
      if (move === "restart") restarts++;
      return move === "restart" ? { round: 0 } : move ? { round: state.round + 1 } : state;
    },
  };
  const options = {
    gameId: "rounds",
    rulesRevision: "1",
    bots: [() => "next" as const],
    maxTicks: 2,
    done: ({ round }: { round: number }) => round === 2,
    invariant: (_: unknown, tick: number) => (tick > 2 ? "The match is over" : undefined),
    commands: () => ["next", "restart"] as const,
  };
  const sound = defineProject(rounds, options).fuzz();
  assert(sound.ok && sound.finished > 0 && sound.ticks <= 200, JSON.stringify(sound));
  assert(restarts > 0 && (sound.commands?.restart?.accepted ?? 0) > 0);

  const crash = defineProject(
    {
      ...rounds,
      step(state, inputs) {
        if (!words[state.round]?.length) throw new Error("No word");
        return rounds.step(state, inputs);
      },
    },
    options,
  ).fuzz();
  assert(!crash.ok);
  // The end is at tick 2, and the room steps again at once.
  assert.deepEqual([crash.reason, crash.tick], ["step threw: No word", 3]);
  assert.equal(crash.trace?.steps.length, 2);

  // Such a trace can hold steps after the end. A retest plays them and leaves the invariant out there too.
  type Count = { n: number };
  const count = (fails: (n: number) => boolean, invariant?: (state: Count) => string | undefined) =>
    defineProject<Count, number>(
      {
        slots: 1,
        tickMs: 100,
        initial: () => ({ n: 0 }),
        accepts: (value): value is number => value === 1,
        step({ n }) {
          if (fails(n)) throw new Error("No step");
          return { n: n + 1 };
        },
      },
      {
        gameId: "count",
        rulesRevision: "1",
        bots: [() => 1],
        maxTicks: 5,
        done: ({ n }) => n === 3,
        invariant: invariant ?? (({ n }) => (n > 3 ? "Played past the end" : undefined)),
      },
    );
  const late = count(n => n === 5).fuzz();
  assert(!late.ok && late.tick === 6 && late.trace?.steps.length === 5);
  const { trace } = late;
  const fixed = count(() => false);
  assert(fixed.fuzz().ok);
  assert.deepEqual(fixed.retestInvariant(trace), { ok: true, ticks: 5 });
  assert.throws(() => count(n => n === 4).retestInvariant(trace), /No step/);
  // The state that ends the match still counts.
  const final = count(
    () => false,
    ({ n }) => (n === 3 ? "Bad end" : undefined),
  ).retestInvariant(trace);
  assert(!final.ok && final.code === "assertion" && final.tick === 3);

  // The list describes the match, so it can fail after the end but not before it.
  const lists: (() => unknown)[] = [() => assert.fail("No hand"), () => undefined, () => [NaN]];
  for (const list of lists) {
    let failed = 0;
    const listAt = (end: number) =>
      defineProject(rounds, {
        ...options,
        commands({ round }) {
          if (round !== end) return ["next"];
          failed++;
          return list() as "next"[];
        },
      }).fuzz();
    const over = listAt(2);
    assert(over.ok && failed > 0, JSON.stringify(over));
    const early = listAt(1);
    assert(!early.ok && early.source === "commands");
  }
});
