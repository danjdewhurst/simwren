import type { Game } from "../../src/game.ts";
import { command, flag, integer, oneOf } from "../../src/input.ts";
import { type Box, overlaps } from "../../src/physics.ts";
import { type Course, courses, walkerAt, walkerSize } from "./levels.ts";
import { groundTicks, type Move, type Runner, run, size } from "./motion.ts";

export type Player = Runner & {
  /** This seat has a page or a bot. Each page sends one command when it joins. */
  here: boolean;
  /** Ticks until the runner can move after a fall. */
  wait: number;
  /** Counts falls and hits in the whole run. A client also uses it to see each one. */
  falls: number;
  /** This runner reached the great lantern of the level. */
  home: boolean;
};
export type State = {
  /** The index of the level. */
  level: number;
  /** Ticks in this level. It moves the thornbacks. */
  clock: number;
  /** Ticks of play in all levels. */
  time: number;
  players: Player[];
  /** The sparks of this level that the runners have, by index. */
  sparks: number[];
  /** Sparks from the levels before. */
  saved: number;
  /** How many lanterns of this level are lit. A fallen runner returns to the last one. */
  lit: number;
  /** Ticks until the level ends without the partner, or 0 while no runner is home. */
  left: number;
  /** Ticks since the great lantern was lit, or 0. */
  over: number;
};

/** A fallen runner waits this long at the lantern. */
export const waitTicks = 12;
/** After one runner is home, the partner has this long. A bot runs each whole level in less time. */
export const homeTicks = 500;
/** A result shows at least this long. Then a jump goes on. */
export const resultTicks = 30;
/** The next level starts by itself after this time. The end of the run waits for a jump. */
const nextTicks = 120;

export const sparkTotal = courses.reduce((sum, { sparks }) => sum + sparks.length, 0);
export const courseOf = ({ level }: Pick<State, "level">) => courses[level] as Course;
/** The great lantern of the last level is lit. */
export const finished = ({ level, over }: State) => over > 0 && level === courses.length - 1;
/** Ticks as minutes and seconds for the page. Cut them to tenths once, so the seconds never round up to 60. */
export function clockText(ticks: number) {
  const tenths = Math.floor((ticks * game.tickMs) / 100);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

function place(course: Course, lit: number, slot: number): Pick<Runner, "x" | "y"> {
  const { x, y } = course.lanterns[lit - 1] ?? { x: course.start.x, y: course.start.y + 16 };
  return { x: x + (slot ? 8 : -3), y: y - size.height };
}
const still = { vx: 0, vy: 0, ground: groundTicks, buffer: 0, rising: false };

function enter(level: number, before?: State): State {
  const course = courseOf({ level });
  return {
    level,
    clock: 0,
    time: before?.time ?? 0,
    players: [0, 1].map(slot => ({
      hold: { x: 0, jump: false, presses: 0 },
      here: false,
      falls: 0,
      ...before?.players[slot],
      ...size,
      ...still,
      ...place(course, 0, slot),
      wait: 0,
      home: false,
    })),
    sparks: [],
    saved: before ? before.saved + before.sparks.length : 0,
    lit: 0,
    left: 0,
    over: 0,
  };
}

/** Move one runner during play. After a fall it waits first. */
export function advance(course: Course, player: Player, input: Move | null): Player {
  if (!player.wait) return run(course, player, input);
  return { ...player, hold: input ?? player.hold, wait: player.wait - 1 };
}

/**
 * Move one runner. The browser predicts with it too. It decides no fall, spark, lantern or level.
 * During a result a runner only keeps the last command and stands still.
 */
export function move(state: State, slot: number, input: Move | null): Player {
  const player = state.players[slot] as Player;
  if (state.over) return { ...player, hold: input ?? player.hold, vx: 0, vy: 0 };
  return advance(courseOf(state), player, input);
}

/** The runner fell into the sea or touches thorns or a thornback. The boxes of the dangers are small. */
export function hurt(course: Course, clock: number, runner: Box) {
  return (
    runner.y > course.height ||
    course.thorns.some(box => overlaps(box, runner)) ||
    course.walkers.some(walker => {
      const { x } = walkerAt(walker, clock);
      return overlaps(
        { x: x + 2, y: walker.y + 2, width: walkerSize.width - 4, height: walkerSize.height - 2 },
        runner,
      );
    })
  );
}

const shape = command({ x: oneOf(-1, 0, 1), jump: flag(), presses: integer(0, 255) });

export const game: Game<State, Move> = {
  ...shape,
  slots: 2,
  tickMs: 50,
  initial: () => enter(0),
  step(state, inputs) {
    const moved = state.players.map((player, slot) => ({
      ...move(state, slot, inputs[slot] ?? null),
      here: player.here || !!inputs[slot],
    }));
    // A result stays as it is. Only the commands and its timer go on.
    if (state.over) {
      const pressed = moved.some(({ hold }, slot) => hold.presses !== state.players[slot]?.hold.presses);
      const last = finished(state);
      const go = state.over >= resultTicks && (pressed || (!last && state.over >= nextTicks));
      // A new run keeps the seats and clears the results.
      if (go && last) {
        const fresh = enter(0);
        return {
          ...fresh,
          players: fresh.players.map((player, slot) => ({
            ...player,
            here: moved[slot]?.here ?? false,
            hold: moved[slot]?.hold ?? player.hold,
          })),
        };
      }
      const next = { ...state, players: moved, over: state.over + 1 };
      return go ? enter(state.level + 1, next) : next;
    }
    const course = courseOf(state);
    const clock = state.clock + 1;

    const sparks = [...state.sparks];
    let { lit } = state;
    const checked = moved.map((player): Player => {
      if (!player.here || player.wait) return player;
      if (hurt(course, clock, player)) return { ...player, falls: player.falls + 1, wait: waitTicks };
      const middle = { x: player.x + size.width / 2, y: player.y + size.height / 2 };
      course.sparks.forEach((spark, id) => {
        const close = Math.abs(spark.x - middle.x) < 13 && Math.abs(spark.y - middle.y) < 15;
        if (close && !sparks.includes(id)) sparks.push(id);
      });
      // A runner lights each lantern that they pass, also with a high jump.
      const passed = course.lanterns.findLastIndex(({ x }, i) => {
        const goal = i === course.lanterns.length - 1;
        return middle.x >= x && (!goal || player.ground === groundTicks);
      });
      const home = player.home || passed === course.lanterns.length - 1;
      lit = Math.max(lit, Math.min(passed + 1, course.lanterns.length - 1));
      return { ...player, home };
    });
    // Place the fallen runners last, because the partner can light a lantern in the same tick.
    const players = checked.map((player, slot) =>
      player.wait === waitTicks ? { ...player, ...still, ...place(course, lit, slot) } : player,
    );
    const here = players.filter(player => player.here);
    const all = here.length > 0 && here.every(({ home }) => home);
    // An idle or absent partner must not hold up the level for ever.
    const waits = !all && here.some(({ home }) => home);
    const left = waits ? (state.left || homeTicks + 1) - 1 : 0;
    const over = Number(all || (waits && !left));
    return { ...state, clock, time: state.time + Number(here.length > 0), players, sparks, lit, left, over };
  },
};
