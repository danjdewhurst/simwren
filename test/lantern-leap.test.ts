import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { bots } from "../examples/lantern-leap/bot.ts";
import {
  clockText,
  courseOf,
  finished,
  game,
  homeTicks,
  hurt,
  type Player,
  resultTicks,
  type State,
  waitTicks,
} from "../examples/lantern-leap/game.ts";
import { type Course, courses, walkerAt } from "../examples/lantern-leap/levels.ts";
import { project } from "../examples/lantern-leap/match.ts";
import {
  bufferTicks,
  type Ground,
  groundTicks,
  type Move,
  type Runner,
  run,
  size,
} from "../examples/lantern-leap/motion.ts";
import { blend, createDisplay } from "../examples/lantern-leap/prediction.ts";
import { followLights } from "../examples/lantern-leap/scene.ts";
import { createLeapHost, createLeapRooms } from "../examples/lantern-leap/serve.ts";
import type { Snapshot } from "../src/game.ts";
import { overlaps, snap } from "../src/physics.ts";
import { createRandom } from "../src/random.ts";
import { createMatch } from "../src/server/match.ts";

const idle: Move = { x: 0, jump: false, presses: 0 };
const right: Move = { x: 1, jump: false, presses: 0 };
const leap: Move = { x: 1, jump: true, presses: 1 };

/** A floor from x = 0 to 160 with its top at y = 160, and a floor 160 units lower. */
const cliff: Ground = {
  solids: [
    { x: 0, y: 160, width: 160, height: 16 },
    { x: -1600, y: 320, width: 9600, height: 16 },
  ],
  planks: [],
  mushrooms: [],
};
const stand = (x: number, bottom = 160, more: Partial<Runner> = {}): Runner => ({
  ...size,
  x,
  y: bottom - size.height,
  vx: 0,
  vy: 0,
  hold: idle,
  ground: groundTicks,
  buffer: 0,
  rising: false,
  ...more,
});

/** The match with changes in the state and in each runner. Runners stand on a tile given by column and row. */
type Place = Partial<Player> & { column?: number; row?: number };
function at(level: number, places: (Place | undefined)[], more: Partial<State> = {}): State {
  const state = game.initial();
  return {
    ...state,
    level,
    players: state.players.map((player, slot) => {
      const { column = 0, row = 0, ...changes } = places[slot] ?? { column: 1 };
      const here = !!places[slot];
      return { ...player, here, x: column * 16 + 3, y: row * 16 - size.height, ...changes };
    }),
    ...more,
  };
}
const runner = (state: State, slot = 0) => state.players[slot] as Player;
function hold(state: State, inputs: (Move | null)[], ticks: number) {
  let next = state;
  for (let tick = 0; tick < ticks; tick++) next = game.step(next, inputs);
  return next;
}

test("Lantern Leap accepts only exact commands and removes a negative zero", () => {
  for (const move of [idle, right, leap, { x: -1, jump: true, presses: 255 }]) assert(game.accepts(move));
  for (const move of [
    null,
    [],
    "jump",
    {},
    { x: 1, jump: true },
    { x: 2, jump: true, presses: 0 },
    { x: 0.5, jump: true, presses: 0 },
    { x: 0, jump: 1, presses: 0 },
    { x: 0, jump: true, presses: 256 },
    { x: 0, jump: true, presses: -1 },
    { x: 0, jump: true, presses: 0, slot: 1 },
  ])
    assert(!game.accepts(move), JSON.stringify(move));
  assert.deepEqual(game.normalizeInput?.({ x: -0 as 0, jump: false, presses: -0 }), idle);
});

test("a jump has the measured height, length and time, and a tap stays low", t => {
  for (const [name, ticks, height, peak, air, length] of [
    ["tap", 1, 17.5, 4, 9, 49.5],
    ["short hold", 4, 43, 7, 15, 82.5],
    ["full hold", 99, 50, 8, 17, 93.5],
  ] as const) {
    let body = stand(0, 320, { vx: 5.5 });
    let [top, topTick, tick] = [body.y, 0, 0];
    do {
      tick++;
      body = run(cliff, body, { ...leap, jump: tick <= ticks });
      if (body.y < top) [top, topTick] = [body.y, tick];
    } while (body.ground !== groundTicks);
    t.diagnostic(
      `${name}: ${306 - top} units high, ${body.x} long, peak after ${topTick * 50} ms, ${tick * 50} ms in the air`,
    );
    assert.deepEqual([306 - top, topTick, tick, body.x], [height, peak, air, length], name);
  }
  let body = stand(0, 320);
  let ticks = 0;
  for (; body.vx < 5.5; ticks++) body = run(cliff, body, right);
  assert.equal(ticks, 4, "Full speed after 200 ms");
});

/** Run off the cliff and press the jump some ticks after the last tick on the ground. */
function late(ticks: number) {
  let body = stand(140, 160, { vx: 5.5 });
  while (body.ground === groundTicks) body = run(cliff, body, right);
  for (let tick = 1; tick < ticks; tick++) body = run(cliff, body, right);
  return run(cliff, body, leap).vy < 0;
}
test("coyote time: a jump works for two ticks after the edge and no longer", () => {
  assert.deepEqual([1, 2, 3, 4].map(late), [true, true, false, false]);
  // One jump uses the ground up, so a second press in the air does nothing.
  const body = run(cliff, stand(20), leap);
  assert(run(cliff, body, { ...leap, presses: 2 }).vy > body.vy);
});

/** Fall, press the jump some ticks before the first tick on the ground, and look for a jump. */
function early(ticks: number) {
  const start = stand(20, 100, { ground: 0 });
  let body = start;
  let landing = 0;
  for (; body.ground !== groundTicks; landing++) body = run(cliff, body, idle);
  body = start;
  for (let tick = 1; tick <= landing + 1; tick++)
    body = run(cliff, body, tick > landing - ticks ? { ...leap, x: 0 } : idle);
  return body.vy < 0;
}
test("jump buffer: a press counts for three ticks before the landing and no longer", () => {
  assert.equal(bufferTicks, 4);
  // A press zero ticks before means the first tick on the ground.
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(early), [true, true, true, true, false, false]);
});

test("a tap that starts and ends within one tick still jumps, in the room and in the prediction", () => {
  const room = createMatch<State, Move, State>(game);
  room.queue(0, { x: 0, jump: true, presses: 1 });
  room.queue(0, { x: 0, jump: false, presses: 1 });
  room.advance();
  assert(runner(room.state).vy < 0);
  let top = runner(room.state).y;
  const ground = runner(game.initial()).y;
  for (let tick = 0; tick < 20; tick++) {
    room.advance();
    top = Math.min(top, runner(room.state).y);
  }
  assert.equal(ground - top, 17.5, "It is a low jump");

  const display = createDisplay();
  const frame = { slot: 0, connected: [true, false], state: game.initial(), ack: 0 };
  display.receive({ ...frame, tick: 10 }, 0);
  display.receive({ ...frame, tick: 11 }, 50);
  let sequence = 0;
  const send = () => ++sequence;
  display.press();
  display.steer({ x: 0, jump: true }, send, 60);
  display.steer({ x: 0, jump: false }, send, 62);
  assert.equal(sequence, 2);
  assert((display.predicted(200)?.y ?? ground) < ground - 10);
});

test("a plank holds a runner only from above, and a mushroom gives the same bounce to all", () => {
  const level: Ground = {
    solids: [
      { x: 0, y: 160, width: 160, height: 16 },
      { x: 160, y: 160, width: 48, height: 16 },
    ],
    planks: [{ x: 0, y: 128, width: 100, height: 4 }],
    mushrooms: [{ x: 160, y: 160, width: 48, height: 16 }],
  };
  let body = stand(20);
  const heights = new Set<number>();
  for (let tick = 0; tick < 40; tick++) {
    body = run(level, body, { x: 0, jump: true, presses: 1 });
    heights.add(body.y);
  }
  assert.equal(body.y + size.height, 128, "The runner stands on the plank");
  assert(Math.min(...heights) < 128 - 28, "The runner went through the plank");
  for (const held of [true, false]) {
    body = stand(178, 130, { ground: 0 });
    let [top, bounced] = [Infinity, false];
    for (let tick = 0; tick < 24; tick++) {
      body = run(level, body, { x: 0, jump: held, presses: 0 });
      bounced ||= body.vy < -15;
      if (bounced) top = Math.min(top, body.y);
    }
    // The jump button gives a little more time at the top, but a release never cuts a bounce.
    assert(146 - top >= 95 && 146 - top <= 102, String(146 - top));
  }
});

test("a fall, thorns and a thornback bring only that runner back to the last lantern", () => {
  const course = courses[0] as Course;
  const thorn = course.thorns[0];
  const walker = course.walkers[0];
  const lantern = course.lanterns[0];
  assert(thorn && walker && lantern);
  const clock = 20;
  const cases: Record<string, Place> = {
    sea: { x: 24 * 16, y: course.height - 1, vy: 9, ground: 0 },
    thorns: { x: thorn.x - 12, y: thorn.y + 9 - size.height, vx: 5.5 },
    thornback: { x: walkerAt(walker, clock + 1).x, y: 8 * 16 - size.height },
  };
  for (const [name, place] of Object.entries(cases)) {
    const start = at(0, [place, { column: 30, row: 10 }], { lit: 1, clock, sparks: [0, 4] });
    let state = game.step(start, [right, null]);
    assert.deepEqual([runner(state).falls, runner(state).wait], [1, waitTicks], name);
    assert(Math.abs(runner(state).x - lantern.x) < 16, name);
    assert.equal(runner(state, 1).falls, 0);
    assert.equal(runner(state, 1).x, runner(start, 1).x);
    assert.deepEqual(state.sparks, [0, 4], "The sparks stay");
    const { x } = runner(state);
    state = hold(state, [right, null], waitTicks);
    assert.equal(runner(state).x, x, "A fallen runner waits");
    assert(runner(hold(state, [right, null], 2)).x > x);
  }
});

test("each runner lights the lanterns for both, and the way of a spark counts once", () => {
  const course = courses[0] as Course;
  let state = at(0, [
    { column: 27, row: 10 },
    { column: 6, row: 11 },
  ]);
  state = hold(state, [right, right], 12);
  assert.equal(state.lit, 1);
  assert(state.sparks.length > 0);
  assert.equal(new Set(state.sparks).size, state.sparks.length);
  // The partner falls and comes to the lantern that they never reached.
  const fall = { ...state, players: state.players.map((p, i) => (i ? { ...p, y: course.height + 1 } : p)) };
  const lantern = course.lanterns[0];
  assert(lantern);
  assert(Math.abs(runner(game.step(fall, [null, null]), 1).x - lantern.x) < 24);
});

test("the great lantern waits for both runners, and only for runners that are here", () => {
  const goal = (courses[0] as Course).lanterns.at(-1);
  assert(goal);
  const home: Place = { column: goal.x / 16, row: goal.y / 16 };
  assert.equal(game.step(at(0, [home, undefined]), [null, null]).over, 1);
  let state = game.step(at(0, [home, { column: 3, row: 11 }]), [null, null]);
  assert.deepEqual([state.over, runner(state).home], [0, true]);
  // The first runner can walk away. The partner then ends the level alone.
  state = hold(state, [{ ...right, x: -1 }, null], 10);
  assert.equal(state.over, 0);
  const players = [runner(state), { ...runner(state, 1), x: goal.x, y: goal.y - size.height }];
  assert.equal(game.step({ ...state, players }, [null, null]).over, 1);
  // A page that only looks sends one command, and then the level waits for it.
  assert.equal(game.step(at(0, [home, undefined]), [null, idle]).over, 0);
  // Nobody is here before the first command.
  assert.equal(hold(game.initial(), [null, null], 5).time, 0);
});

test("a level ends 25 seconds after the first runner is home, also with an idle partner", t => {
  const goal = (courses[0] as Course).lanterns.at(-1);
  assert(goal);
  const start = at(0, [
    { column: goal.x / 16, row: goal.y / 16 },
    { column: 3, row: 11 },
  ]);
  let state = game.step(start, [null, null]);
  assert.deepEqual([state.left, state.over], [homeTicks, 0]);
  assert.equal(homeTicks * game.tickMs, 25_000);
  // Nothing stops the countdown: the first runner walks away and the partner falls.
  state = hold(state, [{ ...right, x: -1 }, right], homeTicks - 1);
  assert.deepEqual([state.left, state.over, runner(state, 1).home], [1, 0, false]);
  state = game.step(state, [null, null]);
  assert.deepEqual([state.left, state.over], [0, 1]);
  assert.equal(hold(state, [null, null], 200).level, 1);
  // One runner alone gets no countdown, and a partner in time ends it.
  assert.deepEqual([game.step(at(0, [{ column: goal.x / 16, row: goal.y / 16 }]), [null, null]).left], [0]);
  const together = at(
    0,
    [
      { x: goal.x, y: goal.y - 14 },
      { x: goal.x, y: goal.y - 14 },
    ],
    { left: 40 },
  );
  assert.deepEqual([game.step(together, [null, null]).over, game.step(together, [null, null]).left], [1, 0]);
  // The other bot has time for a whole level, even if it starts when the first one is home.
  for (const [level, course] of courses.entries()) {
    const end = course.lanterns.at(-1);
    assert(end);
    const base = game.initial();
    const from = { ...stand(course.start.x + 3, course.start.y + 16), here: true };
    let race = at(level, [undefined, { column: end.x / 16, row: end.y / 16 }]);
    race = { ...race, players: [{ ...(base.players[0] as Player), ...from }, runner(race, 1)] };
    while (!race.over) race = game.step(race, [bots[0]?.(race) ?? null, null]);
    assert(runner(race).home, `${course.id}: the bot needs more time`);
    t.diagnostic(`${course.id}: a bot from the start needs ${(race.clock * 0.05).toFixed(1)} of 25 s`);
  }
});

test("a result stays as it is, in the room and in the prediction", () => {
  const course = courses[0] as Course;
  const [thorn, spark] = [course.thorns[0], course.sparks.at(-1)];
  assert(thorn && spark);
  // One runner is in the air at a spark and the other stands in the thorns.
  const state = at(
    0,
    [
      { x: spark.x, y: spark.y, vx: 5.5, vy: -9, ground: 0, hold: right },
      { x: thorn.x, y: thorn.y, falls: 2, wait: 5 },
    ],
    { over: 3, clock: 100, time: 90, sparks: [0], lit: 1 },
  );
  const facts = ({ level, clock, time, sparks, saved, lit, left, players }: State) => ({
    ...{ level, clock, time, sparks, saved, lit, left },
    players: players.map(({ x, y, falls, wait, home }) => ({ x, y, falls, wait, home })),
  });
  const next = hold(
    state,
    [
      { ...right, jump: true },
      { ...idle, x: -1 },
    ],
    resultTicks - 4,
  );
  assert.deepEqual(facts(next), facts(state));
  assert.equal(next.over, resultTicks - 1);
  assert.deepEqual([runner(next).hold.jump, runner(next, 1).hold.x], [true, -1], "The commands go on");

  const display = createDisplay();
  const frame = { slot: 0, connected: [true, true], ack: 0 };
  display.receive({ ...frame, state, tick: 10 }, 0);
  display.receive({ ...frame, state: game.step(state, [null, null]), tick: 11 }, 50);
  let sequence = 0;
  display.press();
  display.steer({ x: 1, jump: true }, () => ++sequence, 60);
  const view = display.view(300);
  assert(view);
  assert.equal(sequence, 1);
  assert.deepEqual([runner(view).x, runner(view).y, view.clock], [spark.x, spark.y, 100]);
});

test("a paused replay shows the sparks and lanterns of its tick after a seek in both directions", () => {
  const before = at(0, [{ column: 27, row: 10 }], { clock: 50 });
  const after = { ...before, clock: 60, sparks: [3], lit: 1, over: 1 };
  assert.equal(blend(before, after, 1), after);
  assert.equal(blend(after, before, 1), before);
  assert.deepEqual(blend(before, { ...after, clock: 51 }, 0.5).sparks, []);

  const times = new Map<number, number>();
  const lanterns = 4;
  const lights = (state: State, now: number) => followLights(times, { ...state, lanterns }, now, false);
  assert.deepEqual(followLights(times, { lit: 1, over: 0, lanterns }, 1, true), [], "No burst at the start");
  assert.deepEqual([...times.keys()], [0]);
  assert.deepEqual(lights(before, 2), []);
  assert.deepEqual([...times.keys()], [], "A seek back turns the light off");
  assert.deepEqual(lights(after, 3), [0, 3]);
  assert.deepEqual(
    [...times],
    [
      [0, 3],
      [3, 3],
    ],
  );
  assert.deepEqual(lights(after, 4), []);
  assert.deepEqual(lights({ ...after, over: 0 }, 5), []);
  assert.deepEqual([...times.keys()], [0]);
});

test("the clock never shows 60 seconds", () => {
  const ticks = [0, 1198, 1199, 1200, 2399, 2400, 12_345];
  assert.deepEqual(ticks.map(clockText), [
    "0:00.0",
    "0:59.9",
    "0:59.9",
    "1:00.0",
    "1:59.9",
    "2:00.0",
    "10:17.2",
  ]);
  for (let tick = 0; tick < 24_000; tick++) assert.match(clockText(tick), /^\d+:[0-5]\d\.\d$/);
});

test("a jump goes on after the result, the levels follow by themselves, and the end waits for a jump", () => {
  const goal = (courses[0] as Course).lanterns.at(-1);
  assert(goal);
  const start = at(0, [{ column: goal.x / 16, row: goal.y / 16, falls: 2 }], { sparks: [0, 1], time: 300 });
  const over = hold(start, [null, null], resultTicks - 1);
  const jump = { ...idle, jump: true, presses: 1 };
  assert.equal(game.step(over, [jump, null]).level, 0, "Too early");
  const next = game.step(game.step(over, [null, null]), [jump, null]);
  assert.deepEqual(
    [next.level, next.clock, next.saved, next.sparks, next.lit, next.over],
    [1, 0, 2, [], 0, 0],
  );
  assert.deepEqual([runner(next).falls, runner(next).here, runner(next).home], [2, true, false]);
  assert.equal(next.time, 301, "The result adds no time");
  assert.equal(runner(next).vy, 0, "The jump does not start in the next level");
  assert.equal(hold(start, [null, null], 200).level, 1);

  const last = courses.length - 1;
  const end = (courses[last] as Course).lanterns.at(-1);
  assert(end);
  const done = hold(
    at(last, [{ column: end.x / 16, row: end.y / 16, falls: 1 }], { saved: 9 }),
    [null, null],
    400,
  );
  assert(finished(done));
  const again = game.step(done, [jump, null]);
  assert.deepEqual([again.level, again.time, again.saved, runner(again).falls], [0, 0, 0, 0]);
  assert(runner(again).here);
  assert.equal(runner(again).hold.presses, 1, "The press counter goes on");
});

test("a thornback stays between its ends, away from lanterns and thorns", () => {
  for (const course of courses)
    for (const walker of course.walkers) {
      assert(walker.to - walker.from > 48);
      let before = walkerAt(walker, 0).x;
      assert.equal(before, walker.start);
      for (let clock = 0.5; clock < 800; clock += 0.5) {
        const { x } = walkerAt(walker, clock);
        assert(x >= walker.from && x <= walker.to && Math.abs(x - before) <= 0.625);
        before = x;
      }
      for (const { x, y } of [...course.lanterns, ...course.thorns])
        if (Math.abs(y - walker.y) < 16) assert(x + 13 <= walker.from || x >= walker.to + 14);
    }
});

/** Count the ticks in which a press, held for `held` ticks, brings a runner over the columns from `from` to `to`. */
function chances(course: Course, start: number, bottom: number, [from, to]: [number, number], held: number) {
  let count = 0;
  for (let press = 0; press < 30; press++) {
    let body = stand(start * 16, bottom);
    for (let tick = 0; tick < 60; tick++) {
      const presses = Number(tick >= press);
      body = run(course, body, { x: 1, jump: !!presses && tick < press + held, presses });
      if (body.y > course.height || course.thorns.some(box => overlaps(box, body))) break;
      const lands = tick > press + 2 && (body.ground === groundTicks || body.vy < -15);
      if (lands && body.x + size.width > to * 16) count++;
      if (lands && (body.x + size.width > to * 16 || body.x < from * 16)) break;
    }
  }
  return count;
}

test("each gap and each thorn leaves at least 250 ms to press the jump", t => {
  for (const course of courses) {
    const { rows } = course;
    const thorny = (x: number) => rows.some(row => row[x] === "^");
    // The lowest floor of a column. A ceiling lies above it.
    const floor = (x: number) => {
      let y = rows.length;
      while ("#m".includes(rows[y - 1]?.[x] ?? ".")) y--;
      if (y < rows.length) return y;
      const plank = rows.findIndex(row => row[x] === "=");
      return plank < 0 ? undefined : plank;
    };
    const windows: number[] = [];
    for (let x = 3; x < course.width / 16 - 3; x++) {
      const blocked = thorny(x) ? thorny : (at: number) => floor(at) === undefined;
      const y = floor(x - 1);
      // A runner cannot stand on a mushroom, so its bounce has another test.
      if (!blocked(x) || blocked(x - 1) || y === undefined || rows[y]?.[x - 1] === "m") continue;
      let [start, end] = [x - 1, x];
      while (blocked(end)) end++;
      while (start > x - 5 && floor(start - 1) === y && !thorny(start - 1)) start--;
      windows.push(Math.max(...[8, 4].map(held => chances(course, start, y * 16, [x, end], held))));
    }
    t.diagnostic(`${course.id}: ${windows.map(ticks => ticks * 50).join(", ")} ms`);
    assert(windows.length > 5 && Math.min(...windows) >= 5, course.id);
  }
});

test("every spark and every great lantern can be reached", { timeout: 120_000 }, t => {
  for (const course of courses) {
    const start = { ...stand(course.start.x + 3, course.start.y + 16) };
    const found = new Set<number>();
    const seen = new Set<string>();
    const stack: Runner[] = [start];
    let goal = false;
    while (stack.length && !(goal && found.size === course.sparks.length)) {
      const body = stack.pop() as Runner;
      for (const x of [1, 0, -1] as const)
        for (const jump of ["press", "hold", "none"] as const) {
          if (jump === "press" ? !body.ground : jump === "hold" && !body.hold.jump) continue;
          const presses = (body.hold.presses + Number(jump === "press")) % 256;
          const next = run(course, body, { x, jump: jump !== "none", presses });
          if (next.y > course.height || course.thorns.some(box => overlaps(box, next))) continue;
          const key = [next.x / 5, next.y / 4, next.vx / 2.8, next.vy / 2.5].map(Math.round);
          const id = [...key, next.ground, next.rising && next.hold.jump].join();
          if (seen.has(id)) continue;
          seen.add(id);
          course.sparks.forEach((spark, i) => {
            if (Math.abs(spark.x - next.x - 5) < 13 && Math.abs(spark.y - next.y - 7) < 15) found.add(i);
          });
          goal ||= next.x + 5 >= (course.lanterns.at(-1)?.x ?? Infinity) && next.ground === groundTicks;
          stack.push(next);
        }
    }
    t.diagnostic(`${course.id}: ${found.size} of ${course.sparks.length} sparks, ${seen.size} states`);
    assert(goal && found.size === course.sparks.length, course.id);
  }
});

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

test("random runners never enter a solid or leave the grid", { timeout: 120_000 }, () => {
  const invariant = (state: State) => {
    const course = courseOf(state);
    for (const body of state.players) {
      assert(!course.solids.some(box => overlaps(box, body)), JSON.stringify(body));
      assert([body.x, body.y, body.vx, body.vy].every(value => Number.isInteger(value * 1024)));
      assert(body.y <= course.height);
    }
  };
  for (const [level, course] of courses.entries()) {
    const random = createRandom(level + 1);
    for (let start = 0; start < 12; start++) {
      const lit = start % course.lanterns.length;
      const from = course.lanterns[lit];
      assert(from);
      const place = { x: from.x + 3, y: from.y - size.height };
      let state = at(level, [place, place], { lit: Math.min(lit, course.lanterns.length - 1) });
      const moves = [idle, idle];
      for (let tick = 0; tick < 300 && !state.over; tick++) {
        const inputs = moves.map((move, slot) => {
          if (random.next() < 0.8) return null;
          const presses = (move.presses + Number(random.next() < 0.6)) % 256;
          const x = random.next() < 0.6 ? 1 : random.next() < 0.5 ? 0 : -1;
          const next: Move = { x, jump: random.next() < 0.6, presses };
          moves[slot] = next;
          return next;
        });
        state = game.step(state, inputs);
        invariant(state);
      }
    }
  }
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

type RoomFrame = Snapshot<State> & { epoch?: number };

test("the display starts its commands again in a new match and after a pause", () => {
  const display = createDisplay();
  const frame: Omit<RoomFrame, "state" | "tick"> = { slot: 0, connected: [true, true], ack: 0, epoch: 1 };
  const state = at(0, [{ column: 3, row: 11, hold: { x: 0, jump: false, presses: 7 } }]);
  const sent: Move[] = [];
  let open = true;
  const send = (move: Move) => open && sent.push(move);
  display.steer({ x: 1, jump: false }, send, 0);
  assert.equal(sent.length, 0, "Nothing goes out before the first snapshot");
  const first: RoomFrame = { ...frame, state, tick: 5 };
  display.receive(first, 0);
  // The first command also tells the room that this page is here.
  display.steer({ x: 0, jump: false }, send, 0);
  display.steer({ x: 0, jump: false }, send, 10);
  assert.deepEqual(sent, [{ x: 0, jump: false, presses: 7 }]);
  display.press();
  display.steer({ x: 0, jump: true }, send, 20);
  assert.deepEqual(sent.at(-1), { x: 0, jump: true, presses: 8 });
  // A refused release goes out later.
  open = false;
  display.steer({ x: 0, jump: false }, send, 30);
  open = true;
  display.steer({ x: 0, jump: false }, send, 40);
  assert.deepEqual(sent.at(-1), { x: 0, jump: false, presses: 8 });
  const count = sent.length;
  // After a pause the room can still hold an old command, so the page sends the held one again.
  display.press();
  const resumed: RoomFrame = { ...frame, epoch: 2, state, tick: 6 };
  display.receive(resumed, 50);
  display.steer({ x: 1, jump: false }, send, 60);
  assert.deepEqual(
    sent.slice(count),
    [{ x: 1, jump: false, presses: 7 }],
    "A press during the pause is gone",
  );
  // The same held command goes out once more for the new connection, and the runner shows at once where it is.
  const moved = at(0, [{ column: 4, row: 11, hold: { x: 1, jump: false, presses: 7 } }]);
  const again: RoomFrame = { ...frame, epoch: 3, state: moved, tick: 7 };
  display.receive(again, 70);
  assert.equal(display.view(70)?.players[0]?.x, display.predicted(70)?.x);
  display.steer({ x: 1, jump: false }, send, 70);
  assert.deepEqual(sent.slice(count + 1), [{ x: 1, jump: false, presses: 7 }]);
});

test("the page shows falls, sparks and the partner only from the room", () => {
  const display = createDisplay();
  const course = courses[0] as Course;
  const thorn = course.thorns[0];
  assert(thorn);
  const state = at(0, [
    { x: thorn.x - 20, y: thorn.y + 9 - size.height, vx: 5.5, hold: right },
    { column: 30, row: 10, hold: right },
  ]);
  const frame = { slot: 0, connected: [true, true], ack: 0 };
  display.receive({ ...frame, state, tick: 10 }, 0);
  const next = game.step(state, [null, null]);
  display.receive({ ...frame, state: next, tick: 11 }, 50);
  const inThorns = [100, 120, 140, 160, 180].some(now => {
    const body = display.predicted(now);
    return body && hurt(course, 0, body);
  });
  assert(inThorns, "The runner is in the thorns on the page");
  const view = display.view(200);
  assert(view);
  assert.equal(runner(view).falls, 0);
  assert.deepEqual(view.sparks, next.sparks);
  assert(view.clock > next.clock + 1, "The thornbacks follow the predicted clock");
  assert(runner(view, 1).x <= runner(next, 1).x);
  // The room reports the fall, and the runner stands at the lantern at once.
  const fallen = hold(next, [null, null], 3);
  assert.equal(runner(fallen).falls, 1);
  display.receive({ ...frame, state: fallen, tick: 14 }, 200);
  assert.equal(display.view(200)?.players[0]?.y, runner(fallen).y);
});

test("the partner stands at the start of a new level at once", () => {
  const display = createDisplay();
  const frame = { slot: 0, connected: [true, true], ack: 0 };
  let state = at(0, [{ column: 60 }, { column: 125 }], { over: resultTicks });
  let entered = 0;
  for (let tick = 10; tick < 22; tick++) {
    const from = state.level;
    // The first runner ends the result of the first level with a jump.
    state = game.step(state, [tick < 14 ? null : leap, null]);
    const now = tick * 50;
    display.receive({ ...frame, state, tick }, now);
    if (state.level !== from) entered = now;
    for (const wait of [0, 17, 33]) {
      const view = display.view(now + wait);
      assert(view);
      assert.equal(view.level, state.level);
      if (view.level) assert.equal(runner(view, 1).x, runner(state, 1).x, `${now + wait - entered} ms`);
      else assert.equal(runner(view, 1).x, 125 * 16 + 3);
    }
  }
  assert(entered);
});

test("both hosts serve the browser modules and no other file", { timeout: 60_000 }, async t => {
  const rooms = createLeapRooms();
  t.after(() => rooms.rooms.stop());
  for (const host of [createLeapHost(), rooms]) {
    host.server.listen(0, "127.0.0.1");
    await once(host.server, "listening");
    t.after(() => {
      host.sockets.close();
      host.server.close();
    });
    const address = host.server.address();
    assert(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/`;
    const get = (file: string) => fetch(new URL(file, url), { signal: t.signal });
    assert.equal((await get("")).status, 200);
    // Follow each import from the page, so no module can be missing.
    const seen = new Set<string>();
    const open = ["client.js"];
    for (let file = open.pop(); file; file = open.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      const response = await get(file);
      assert.equal(response.status, 200, file);
      const code = await response.text();
      assert.doesNotMatch(code, /from ?"node:/, file);
      for (const [, path = ""] of code.matchAll(/(?:from|import) ?"(\.[^"]+)"/g))
        open.push(new URL(path, new URL(file, url)).pathname.slice(1));
    }
    assert(seen.has("src/physics.js") && seen.has("scene.js"));
    for (const file of ["serve.js", "bot.js", "match.js", "package.json"])
      assert.equal((await get(file)).status, 404, file);
  }
});
