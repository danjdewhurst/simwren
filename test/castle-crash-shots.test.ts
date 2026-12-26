import assert from "node:assert/strict";
import test from "node:test";
import type { State } from "../examples/castle-crash/game.ts";
import { sunk } from "../examples/castle-crash/shared.ts";
import { miss, shoot, starts } from "./castle-crash-fixture.ts";

test("no first shot up to power 80 sinks a Castle Crash crown, for both starters", () => {
  // The aims and powers that came closest to a win in a wider grid, and the default power.
  const shots = [
    [0, 0, [65, 72, 80]],
    [1, 0, [65, 68, 69, 74]],
    [2, 10, [65, 76, 80]],
    [3, 0, [65, 72, 76, 80]],
  ] as const;
  for (const round of [0, 1] as const)
    for (const [weapon, aim, powers] of shots)
      for (const power of powers) {
        const { view } = shoot(starts[round], { weapon, aim, power });
        assert.equal(sunk(view.bodies, 1 - round), false, `round ${round}, weapon ${weapon}, power ${power}`);
        assert.equal(view.winner, null);
      }
});

test("both Castle Crash starters can win in a few shots at normal power", () => {
  for (const round of [0, 1] as const) {
    let state: State = starts[round];
    for (const shot of [{ weapon: 1 }, { weapon: 3, power: 75 }, { weapon: 3, power: 75 }]) {
      state = shoot(shoot(state, shot), miss);
      if (state.view.winner !== null) break;
    }
    assert.equal(state.view.winner, round);
  }
});
