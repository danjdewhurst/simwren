import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import type { Game } from "../src/game.ts";
import { runBots } from "../src/testing/runner.ts";

const counter: Game<number, number> = {
  slots: 2,
  tickMs: 1,
  initial: () => 0,
  accepts: (value): value is number => value === 1,
  step: (state, inputs) => state + (inputs[0] ?? 0) + (inputs[1] ?? 0),
};

const match = {
  bots: [() => 1, () => null],
  done: (state: number) => state >= 2,
  maxTicks: 2,
};

test("bots see the same state and the observer sees each accepted step exactly once", () => {
  const seen: unknown[] = [];
  const checks: number[] = [];
  let calls = 0;
  const result = runBots(
    {
      ...counter,
      step(state, inputs) {
        calls++;
        return counter.step(state, inputs);
      },
    },
    {
      ...match,
      bots: [(state, tick) => (state === tick - 1 ? 1 : null), state => (state === 0 ? null : 1)],
      onStep: (inputs, state) => seen.push([inputs, state]),
      check: (_, tick) => {
        checks.push(tick);
        return undefined;
      },
    },
  );
  assert.deepEqual(result, { ok: true, ticks: 2, state: 3 });
  assert.deepEqual(seen, [
    [[1, null], 1],
    [[1, 1], 3],
  ]);
  assert.deepEqual(checks, [0, 1, 2]);
  assert.equal(calls, 2);
});

test("changes to the source bot list cannot shorten later frames", () => {
  const bots = [...match.bots];
  const widths: number[] = [];
  const result = runBots(counter, {
    ...match,
    bots,
    onStep(inputs) {
      widths.push(inputs.length);
      bots.pop();
    },
  });
  assert(result.ok);
  assert.deepEqual(widths, [2, 2]);
});

test("an invalid bot command fails before step or observation", () => {
  const seen: number[] = [];
  let calls = 0;
  const result = runBots(
    {
      ...counter,
      step(state, inputs) {
        calls++;
        return counter.step(state, inputs);
      },
    },
    {
      ...match,
      bots: [() => 1, (_, tick) => (tick === 2 ? 9 : null)],
      onStep: (_, state) => seen.push(state),
    },
  );
  assert(!result.ok);
  assert.equal(result.code, "input");
  assert.equal(result.tick, 2);
  assert.match(result.reason, /slot 1/);
  assert.equal(result.ticks, 1);
  assert.equal(result.state, 1);
  assert.deepEqual(seen, [1]);
  assert.equal(calls, 1);
});

test("an assertion failure takes precedence over completion at the budget limit", () => {
  const result = runBots(counter, { ...match, check: state => (state === 2 ? "score too high" : undefined) });
  assert.deepEqual(result, {
    ok: false,
    state: 2,
    ticks: 2,
    tick: 2,
    code: "assertion",
    reason: "score too high",
  });
});

test("a stalled match stops at the budget even if the game state never changes", () => {
  const result = runBots(counter, { ...match, bots: [() => null, () => null] });
  assert(!result.ok);
  assert.equal(result.code, "budget");
  assert.equal(result.tick, 2);
  assert.match(result.reason, /budget/);
  assert.deepEqual(runBots(counter, { ...match, maxTicks: 0, done: () => true }), {
    ok: true,
    ticks: 0,
    state: 0,
  });
});

test("invalid budgets and missing bots fail before the first step", () => {
  for (const options of [
    ...[-1, NaN, Infinity, 2.5, Number.MAX_SAFE_INTEGER + 1].map(maxTicks => ({ maxTicks })),
    { bots: [() => 1] },
    { bots: Array(2) },
  ]) {
    const result = runBots(counter, { ...match, ...options });
    assert(!result.ok);
    assert.equal(result.code, "config");
    assert.equal(result.tick, 0);
  }
});

test("Seed Dash keeps its one-line summary and final-state replay", () => {
  const output = execFileSync(process.execPath, ["examples/seed-dash/playtest.ts"], { encoding: "utf8" });
  assert.equal(output, '{"ok":true,"repeatable":true,"ticks":51,"winner":0,"scores":[5,1]}\n');
});

test("the runner rejects a wrong slot count before it reads the bot list", () => {
  const bots = [() => 1];
  Object.defineProperty(bots, 0, {
    get() {
      assert.fail("unexpected bot access");
    },
  });
  const result = runBots(counter, { ...match, bots });
  assert(!result.ok);
  assert.equal(result.code, "config");
});
