import assert from "node:assert/strict";
import test from "node:test";
import { bots } from "../examples/lantern-leap/bot.ts";
import { courseOf, finished, game, type Player, type State } from "../examples/lantern-leap/game.ts";
import { project } from "../examples/lantern-leap/match.ts";
import type { Move } from "../examples/lantern-leap/motion.ts";
import { createDisplay } from "../examples/lantern-leap/prediction.ts";
import { snap } from "../src/physics.ts";
import { createRandom } from "../src/random.ts";
import { createMatch } from "../src/server/match.ts";

const runner = (state: State, slot = 0) => state.players[slot] as Player;

test("one bot finishes each level alone without a fall", { timeout: 120_000 }, t => {
  const [bot] = bots;
  assert(bot);
  let state = game.initial();
  for (let tick = 0; !finished(state); tick++) {
    assert(tick < 1600, `The bot stays in level ${state.level}`);
    state = game.step(state, [bot(state), null]);
    if (state.over !== 1) continue;
    const { id, sparks } = courseOf(state);
    t.diagnostic(
      `${id}: ${(state.clock * 0.05).toFixed(1)} s, ${state.sparks.length} of ${sparks.length} sparks`,
    );
  }
  assert.equal(runner(state).falls, 0);
  assert(!runner(state, 1).here);
});

test("two bots finish all levels, and the match replays from JSON", { timeout: 180_000 }, t => {
  const { result, trace, summary } = project.playtest();
  assert(result.ok && summary.repeatable, JSON.stringify(summary));
  t.diagnostic(JSON.stringify(summary.report));
  assert(project.replay(JSON.parse(JSON.stringify(trace))).ok);
});

test("fuzz finds no broken rule", { timeout: 240_000 }, () => {
  const fuzz = project.fuzz({ runs: 2 });
  assert(fuzz.ok, JSON.stringify({ ...fuzz, trace: undefined }));
});

/** Two bots run in virtual time. Measure the corrections, the falls and what the page showed. */
function measure(oneWayMs: number, jitterMs: number, seconds: number) {
  const room = createMatch<State, Move, State>(game);
  const display = createDisplay();
  const arrivals = new Map<number, (() => void)[]>();
  let now = 0;
  function link(seed: number) {
    const random = createRandom(seed);
    let last = 0;
    return (receive: () => void) => {
      // A late packet holds up the next one, as TCP does.
      last = Math.max(last, now + 1 + oneWayMs + Math.round((2 * random.next() - 1) * jitterMs));
      arrivals.set(last, [...(arrivals.get(last) ?? []), receive]);
    };
  }
  const [up, down] = [link(1), link(2)];
  let [sequence, ack, presses] = [0, 0, 0];
  const corrections: number[] = [];
  /** How far the room moved the runner at each fall and each new level. The page never expects these. */
  const returns: number[] = [];
  let [step, wrong, latest] = [0, 0, 0];
  let shown: Player | undefined;
  let shownLevel = 0;
  let level = 0;
  const send = (command: Move) => {
    const sent = ++sequence;
    up(() => {
      ack = sent;
      room.queue(0, command);
    });
    return sent;
  };
  for (; now < seconds * 1000; now++) {
    for (const receive of arrivals.get(now) ?? []) receive();
    arrivals.delete(now);
    if (now % game.tickMs === 0) {
      if (now) room.advance();
      const next = { ...room.snapshot(0, [true, true]), tick: room.tick, ack };
      const partner = bots[1]?.(next.state);
      if (partner) room.queue(1, partner);
      down(() => {
        const before = display.predicted(now);
        display.receive(next, now);
        latest = runner(next.state).falls;
        const after = display.predicted(now);
        if (!before || !after) return;
        const way = Math.hypot(after.x - before.x, after.y - before.y);
        const moved = after.falls !== before.falls || next.state.level !== level;
        (moved ? returns : corrections).push(way);
        level = next.state.level;
      });
    }
    if (now % 17) continue;
    const view = display.view(now);
    if (!view) continue;
    if (now % 51 === 0) {
      // The rules need whole steps of the grid, and the view lies between two ticks.
      const players = view.players.map(body => ({ ...body, x: snap(body.x), y: snap(body.y) }));
      const move = bots[0]?.({ ...view, players });
      if (move) {
        if (move.presses !== runner(view).hold.presses && move.jump) {
          display.press();
          presses++;
        }
        display.steer(move, send, now);
      }
    }
    const body = runner(view);
    if (body.falls !== latest) wrong++;
    if (shown && shown.falls === body.falls && shownLevel === view.level)
      step = Math.max(step, Math.hypot(body.x - shown.x, body.y - shown.y));
    shown = body;
    shownLevel = view.level;
  }
  corrections.sort((a, b) => a - b);
  const part = (p: number) => corrections[Math.ceil(p * corrections.length) - 1] ?? 0;
  return {
    p50: part(0.5),
    p95: part(0.95),
    max: part(1),
    step,
    wrong,
    falls: latest,
    returns: returns.length,
    presses,
  };
}

for (const [delay, jitter, p95] of [
  [0, 0, 1],
  [40, 0, 1],
  [80, 40, 8],
] as const)
  test(`the own runner stays smooth at ${delay} ms each way with ${jitter} ms of jitter`, {
    timeout: 180_000,
  }, t => {
    const result = measure(delay, jitter, 30);
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.wrong, 0, "The page showed a fall before the room");
    assert(result.falls > 0 && result.returns >= result.falls, "The measure includes no fall");
    assert.equal(result.p50, 0);
    assert(result.p95 <= p95, JSON.stringify(result));
    assert(result.step < 16, "The runner jumps on the screen");
  });
