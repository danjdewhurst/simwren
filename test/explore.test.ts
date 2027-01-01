import assert from "node:assert/strict";
import test from "node:test";
import { course, trial } from "../examples/studio/explore.ts";
import { type Game, simulate } from "../src/game.ts";
import { explore, type Exploration } from "../src/testing/index.ts";

for (const coop of [false, true]) {
  for (const broken of [false, true]) {
    test(`Studio ${coop ? "co-op" : "solo"} ${broken ? "broken" : "playable"} route replays from JSON`, () => {
      const result = trial(coop, broken);
      assert.deepEqual(trial(coop, broken), result);
      const { report, baselineAreas } = result;
      const { game, plan } = course(coop, broken);
      const frames = JSON.parse(JSON.stringify(report.frames));
      const state = simulate(game, frames);
      assert.equal(state.won, !broken);
      assert.equal(state.joined[1], coop);
      assert.equal(report.frames.length, broken ? 6 : 30);
      assert.equal(report.progress.finish, Number(!broken));
      if (broken) {
        assert(report.status === "defect");
        assert.equal(plan.check?.(state), report.reason);
        assert.equal(plan.check?.(simulate(game, frames.slice(0, -1))), undefined);
      } else {
        assert.equal(report.status, "complete");
        assert.deepEqual([report.visited.length, baselineAreas], coop ? [14, 4] : [11, 8]);
      }
    });
  }
}

const game: Game<number, number> = {
  slots: 1,
  tickMs: 10,
  initial: () => 0,
  accepts: (n): n is number => Number.isInteger(n),
  legal: (state, slot, n) => slot === 0 && n > state,
  step: (state, [n]) => {
    assert(n === null || (typeof n === "number" && n > state));
    return n ?? state;
  },
};
const plan: Exploration<number, number> = {
  seed: 1,
  maxActions: 10,
  timeLimitMs: 5000,
  objectives: [{ name: "exit", progress: s => s / 4 }],
  areas: s => [String(s)],
  candidates: s => (s === 0 ? [[1], [2]] : s === 2 ? [[4]] : [[3]]),
};

test("progress directs equal-depth search and checks precede success", () => {
  const result = explore(game, { ...plan, maxActions: 3 });
  assert.equal(result.status, "complete");
  assert.deepEqual(result.frames, [[2], [4]]);
  const defect = explore(game, { ...plan, check: s => (s === 4 ? "trap" : undefined) });
  assert.equal(defect.status, "defect");
  assert.deepEqual(defect.frames, result.frames);
  assert.equal(explore(game, { ...plan, maxActions: 0, check: () => "spawn" }).status, "defect");
});

test("reject illegal and malformed commands before a step, count attempts and identify dead ends", () => {
  const result = explore(game, {
    ...plan,
    candidates: () => [[null], [-1], ["bad" as unknown as number], [1]],
  });
  assert.equal(result.status, "exhausted");
  assert.deepEqual(result.stuck, [{ depth: 1, areas: ["1"] }]);
  assert.equal(result.actions, 8);
  assert.deepEqual(result.visited, ["0", "1"]);
  assert.deepEqual(result.frames, [[1]]);
  assert.throws(() => explore(game, { ...plan, candidates: () => [[]] }), /slots/);
});

test("exploration steps and reports the normalized command, like a live room", () => {
  interface Move {
    dx: number;
  }
  const walk: Game<number, Move> = {
    slots: 1,
    tickMs: 10,
    initial: () => 0,
    accepts: (value): value is Move => typeof (value as Move | null)?.dx === "number",
    normalizeInput: ({ dx }) => ({ dx: Math.sign(dx) }),
    legal: (_state, _slot, { dx }) => Number.isInteger(dx),
    step: (x, [move]) => x + (move?.dx ?? 0),
  };
  const report = explore(walk, {
    ...plan,
    objectives: [{ name: "exit", progress: x => Math.max(0, x) / 2 }],
    areas: x => [String(x)],
    candidates: () => [["bad" as unknown as Move], [{ dx: 0.5 }]],
  });
  assert.equal(report.status, "complete");
  assert.deepEqual(report.frames, [[{ dx: 1 }], [{ dx: 1 }]]);
  assert.equal(simulate(walk, report.frames), 2);
});

test("exploration rejects a command that the game normalizes to null, like a live room", () => {
  const faulty: Game<number, number> = {
    ...game,
    slots: 2,
    normalizeInput: () => null as unknown as number,
    step: state => state + 1,
  };
  const report = explore(faulty, { ...plan, candidates: () => [[1, null]] });
  assert.equal(report.status, "exhausted");
  assert.deepEqual(report.frames, []);
  assert.deepEqual(report.stuck, [{ depth: 0, areas: ["0"] }]);
});

test("partial searches never prove defects and invalid parameters fail early", () => {
  const result = explore(game, { ...plan, maxActions: 2 });
  assert.equal(result.status, "action-limit");
  assert.deepEqual(result.progress, { exit: 0.5 });
  assert.equal(explore(game, { ...plan, timeLimitMs: 0 }).status, "time-limit");
  for (const invalid of [
    { seed: -1 },
    { maxActions: 0.5 },
    { timeLimitMs: Infinity },
    { objectives: [] },
    { objectives: [...plan.objectives, ...plan.objectives] },
    { objectives: [{ name: "bad", progress: () => NaN }] },
  ])
    assert.throws(() => explore(game, { ...plan, ...invalid }));
});

test("the seed breaks ties between routes without changing shortest distance", () => {
  const search = (seed: number) =>
    explore(game, {
      ...plan,
      seed,
      objectives: [{ name: "exit", progress: s => Number(s === 4) }],
      candidates: s => (s === 0 ? [[1], [2]] : [[4]]),
    });
  assert.deepEqual(search(1).frames, [[1], [4]]);
  assert.deepEqual(search(2).frames, [[2], [4]]);
});

test("private games cannot expose hidden state to exploration callbacks at runtime", () => {
  const privateGame = { ...game, view: () => "hidden" };
  assert.throws(
    () => explore(privateGame as unknown as Game<number, number>, { ...plan, areas: () => assert.fail() }),
    /public game/,
  );
});

test("budgets stop between sibling commands without a false dead end", t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  for (const limit of ["action-limit", "time-limit"]) {
    now = 0;
    const result = explore(
      {
        ...game,
        step(state, inputs) {
          now++;
          return game.step(state, inputs);
        },
      },
      {
        ...plan,
        maxActions: limit === "action-limit" ? 1 : 10,
        timeLimitMs: limit === "time-limit" ? 1 : 10,
      },
    );
    assert.equal(result.status, limit);
    assert.equal(result.actions, 1);
    assert.deepEqual(result.frames, [[1]]);
    assert.deepEqual(result.stuck, []);
  }
});

test("both slots must pass the command predicate and slot rules", () => {
  const result = explore(
    {
      ...game,
      slots: 2,
      legal: (_, slot, n) => slot === 0 || n !== 2,
      step: () => assert.fail("invalid frame reached step"),
    },
    {
      ...plan,
      candidates: () => [
        [1, 1.5],
        [1, 2],
      ],
    },
  );
  assert.equal(result.actions, 2);
  assert.equal(result.status, "exhausted");
});

test("a shorter defect route wins over a higher-progress detour", () => {
  const result = explore(game, {
    ...plan,
    candidates: s => (s === 0 ? [[2], [1]] : s === 2 ? [[3]] : [[4]]),
    check: s => (s === 4 ? "trap" : undefined),
  });
  assert.equal(result.status, "defect");
  assert.deepEqual(result.frames, [[1], [4]]);
});

test("lossy commands and states cannot yield misleading JSON evidence", () => {
  assert.throws(() => explore({ ...game, legal: () => true }, { ...plan, candidates: () => [[-0]] }), /sign/);
  assert.throws(() => explore({ ...game, step: () => Infinity }, plan), /finite/);
  assert.throws(() => explore({ ...game, initial: () => NaN }, plan), /finite/);
});

test("an exhausted action budget stops before the next frontier sort", t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const result = explore(game, {
    ...plan,
    maxActions: 2,
    timeLimitMs: 5,
    areas(state) {
      if (state === 2) now = 10;
      return [String(state)];
    },
  });
  assert.equal(result.status, "action-limit");
});
