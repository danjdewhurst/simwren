import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createHost } from "../src/server/host.ts";
import { createMatch, roomTimer, stepClock } from "../src/server/match.ts";
import type { Game } from "../src/game.ts";
import { createPredictor } from "../src/predict.ts";
import { attachRoom } from "../src/server.ts";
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
});

test("every host refuses a tick length that a Node timer would run at full speed", () => {
  const counter: Game<number, never> = {
    slots: 1,
    tickMs: 10,
    initial: () => 0,
    accepts: (_value): _value is never => false,
    step: n => n + 1,
  };
  const message = "Use a number from 1 to 2147483647 for tickMs.";
  for (const tickMs of [0, -1, 0.001, 3e9, Number.NaN, Infinity, undefined as unknown as number])
    for (const cadence of [undefined, { every: 1 }]) {
      const rules = { ...counter, tickMs, ...(cadence && { cadence }) };
      const refused = { name: "RangeError", message };
      assert.throws(() => roomTimer(rules), refused, String(tickMs));
      assert.throws(() => attachRoom(createServer(), rules), refused, String(tickMs));
      assert.throws(() => createHost(rules, {}), refused, String(tickMs));
    }
  for (const tickMs of [1, 1000 / 30, 2147483647]) assert.doesNotThrow(() => roomTimer({ tickMs }));
});

test("prediction learns the command delay at each snapshot cadence", () => {
  type Walker = { x: number; step: 1 | -1 };
  const tickMs = 1000 / 30;
  const walk: Game<Walker, 1 | -1> = {
    slots: 1,
    tickMs,
    initial: () => ({ x: 0, step: 1 }),
    accepts: (value): value is 1 | -1 => value === 1 || value === -1,
    step: (state, [input]) => {
      const step = input ?? state.step;
      return { x: state.x + step, step };
    },
  };
  for (const every of [1, 2, 3]) {
    const match = createMatch(walk);
    const timer = roomTimer({ tickMs, cadence: { every } });
    const display = createPredictor<Walker, 1 | -1>({
      tickMs,
      predict: (view, _slot, input) => walk.step(view, [input]),
      blend: (from, to, t) => ({ ...to, x: from.x + (to.x - from.x) * t }),
    });
    // Messages take 80 ms each way. The player turns around at 700 ms intervals.
    const events: { at: number; run: (now: number) => void }[] = [];
    const jumps: number[] = [];
    let ack = 0;
    let sent = 0;
    for (let ms = 0; ms < 30_000; ms++) {
      while (events[0] && events[0].at <= ms) events.shift()?.run(ms);
      if (ms >= match.tick * tickMs) {
        match.advance();
        if (timer.due(match.tick, match.state)) {
          const frame = { slot: 0, connected: [true], state: match.state, tick: match.tick, ack };
          events.push({
            at: ms + 80,
            run(now) {
              const before = display.view(now)?.x ?? 0;
              display.receive(frame, now);
              if (now > 5000) jumps.push(Math.abs((display.view(now)?.x ?? 0) - before));
            },
          });
        }
      }
      if (ms % 700 === 350) {
        const sequence = ++sent;
        const step = sequence % 2 ? -1 : 1;
        display.input(sequence, step, ms);
        events.push({
          at: ms + 80,
          run() {
            match.queue(0, step);
            ack = sequence;
          },
        });
      }
    }
    // On a steady link, a snapshot confirms the prediction. A wrong delay moves the view by two steps or more.
    assert(jumps.length > 200, String(jumps.length));
    assert(Math.max(...jumps) < 0.1, `every ${every}: ${Math.max(...jumps)}`);
  }
});

test("interpolation moves in even steps at each snapshot cadence", () => {
  const tickMs = 1000 / 30;
  // Snapshots 10 ticks apart need a longer history than eight ticks.
  for (const every of [1, 2, 3, 10]) {
    const { due } = roomTimer({ tickMs, cadence: { every } });
    const display = createPredictor<number, never>({
      tickMs,
      blend: (from, to, t) => from + (to - from) * t,
    });
    const steps: number[] = [];
    let tick = 0;
    let last = 0;
    // The object moves one unit per tick. At 60 Hz each frame must move it half a unit.
    for (let frame = 0; frame < 1200; frame++) {
      const now = frame * (1000 / 60);
      while ((tick + 1) * tickMs + 20 <= now) {
        tick++;
        const at = tick * tickMs + 20;
        if (due(tick, null)) display.receive({ slot: 0, connected: [true], state: tick, tick }, at);
      }
      const shown = display.view(now) ?? 0;
      if (now > 5000) steps.push(shown - last);
      last = shown;
    }
    assert(steps.length > 800, String(steps.length));
    for (const step of steps) assert(Math.abs(step - 0.5) < 1e-6, `every ${every}: ${step}`);
  }
});
