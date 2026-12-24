import assert from "node:assert/strict";
import { test } from "node:test";
import { bots, moves } from "../examples/burrowbound/bot.ts";
import { game, initial, type State } from "../examples/burrowbound/game.ts";
import { defineProject } from "../src/project.ts";
import { inspectTick, traceTimeline } from "../src/testing/index.ts";

for (const seed of [0, 1, 42, 0xffffffff]) {
  test(`Burrowbound bots escape all five floors and replay every step for seed ${seed}`, () => {
    const project = defineProject(
      { ...game, initial: () => initial(seed) },
      {
        gameId: "burrowbound",
        rulesRevision: "1",
        bots,
        maxTicks: 150,
        done: state => state.outcome !== null,
      },
    );
    const { result, trace } = project.playtest();
    if (!result.ok) assert.fail(`Tick ${result.tick}: ${result.reason}`);
    assert.equal(result.state.outcome, "won");
    assert.deepEqual(moves(result.state), [null, null]);
    const unlocked = traceTimeline(trace, "$.open")
      .points.filter(point => point.value === true)
      .map(point => inspectTick(trace, point.tick).expectedState as State)
      .map(state => state.floor);
    assert.deepEqual(unlocked, [1, 2, 3, 4, 5]);
    const replay = project.replay(JSON.parse(JSON.stringify(trace)));
    assert(replay.ok, JSON.stringify(replay));
    assert.equal(replay.ticks, result.ticks);
  });
}
