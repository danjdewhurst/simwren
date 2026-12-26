import assert from "node:assert/strict";
import { game, type Move, type State } from "../examples/lantern-yard/game.ts";
import { startTicks } from "../examples/lantern-yard/timing.ts";

export function body<T>(value: T | undefined): T {
  assert.ok(value);
  return value;
}

export const idle: Move = { x: 0, z: 0, jump: 0, throw: 0 };

export function run(state: State, inputs: (Move | null)[], ticks: number) {
  let next = state;
  for (let tick = 0; tick < ticks; tick++) next = game.step(next, inputs);
  return next;
}

/** A duel after the countdown. */
export const duel = run(game.initial(), [idle, idle], startTicks);

export type Spot = [x: number, z: number];

/** Change the match in both players' view of the state. */
export const change = (state: State, view: Partial<State["view"]>): State => ({
  ...state,
  view: { ...state.view, ...view },
});
