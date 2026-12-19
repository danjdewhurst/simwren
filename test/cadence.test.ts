import assert from "node:assert/strict";
import test from "node:test";
import { createMatch, roomTimer, stepClock } from "../src/server/match.ts";
import { createPredictor } from "../src/predict.ts";
import { game } from "../examples/seed-dash/game.ts";
import { motion } from "../examples/seed-dash/motion.ts";

test("one minute at 30 Hz preserves authoritative frames at half snapshot rate", () => {
  const tickMs = 1000 / 30;
  function run(every: number) {
    const trace: unknown[] = [];
    const match = createMatch(game, () => ({
      record: (inputs, state) => trace.push({ inputs, state }),
      finish() {},
    }));
    const predictor = createPredictor({ ...motion, tickMs });
    const clock = stepClock(tickMs, 0, 4);
    const timer = roomTimer({ tickMs, cadence: { every } });
    let messages = 0;
    for (let ms = 0; ms <= 60000; ms++) {
      if (!clock(ms).steps) continue;
      const target = { x: match.tick % 10, y: 4 };
      match.queue(0, target);
      predictor.input(match.tick + 1, target, ms);
      match.advance();
      if (timer.due(match.tick, match.state)) {
        messages++;
        predictor.receive(
          { slot: 0, connected: [true, true], state: match.state, tick: match.tick, ack: match.tick },
          ms,
        );
        assert.equal(predictor.stats().pending, 0);
      }
    }
    assert.equal(match.tick, 1800);
    assert.equal(messages, 1800 / every);
    return trace;
  }
  assert.deepEqual(run(1), run(2));
});
test("stalls drop excess debt and urgent results bypass cadence", () => {
  const clock = stepClock(10, 0, 3);
  assert.deepEqual(clock(1000), { steps: 3, delay: 10 });
  assert.equal(clock(1001).steps, 0);
  const timer = roomTimer({ tickMs: 10, cadence: { every: 2, urgent: (done: boolean) => done } });
  assert(timer.due(1, true));
  assert(!timer.due(1, false));
  assert.throws(() => roomTimer({ tickMs: 10, cadence: { every: 0 } }), RangeError);
});

test("the timeout scheduler reaches tick 1800 at exactly one minute", t => {
  let now = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(performance, "now", () => now);
  let ticks = 0;
  let sent = 0;
  const timer = roomTimer({ tickMs: 1000 / 30, cadence: { every: 2 } });
  const stop = timer.start(() => {
    if (timer.due(++ticks, null)) sent++;
  });
  for (now = 1; now <= 60000; now++) t.mock.timers.tick(1);
  stop();
  assert.equal(ticks, 1800);
  assert.equal(sent, 900);
  assert.throws(() => roomTimer({ tickMs: Number.NaN, cadence: { every: 1 } }), RangeError);
});
