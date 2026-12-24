import type { Direction } from "./game.ts";

const opposite: Record<Direction, Direction> = { up: "down", down: "up", left: "right", right: "left" };

/** Turn presses and holds into steps: one tile for each press, then more tiles while the direction stays down. */
export function walkInput(repeatMs = 250) {
  // The latest direction is first.
  let held: Direction[] = [];
  let presses: Direction[] = [];
  let since = 0;
  const release = (direction: Direction) => {
    held = held.filter(other => other !== direction);
  };
  // Keep a short burst. A longer one would move the wren after the player stops.
  const tap = (direction: Direction) => {
    if (presses.length < 3) presses.push(direction);
  };
  return {
    /** Take one step without a hold. */
    tap,
    press(direction: Direction, now: number) {
      release(direction);
      held.unshift(direction);
      since = now;
      tap(direction);
    },
    release,
    /** Take the oldest press that still needs its step. */
    pressed: () => presses.shift(),
    /** The latest held direction with an open tile, so a player can turn a corner with two keys down. */
    repeat(now: number, open: (direction: Direction) => boolean) {
      if (presses.length || now - since < repeatMs) return;
      return held.find((direction, i) => !held.slice(0, i).includes(opposite[direction]) && open(direction));
    },
    /** Drop the presses that wait. A direction that stays down still counts. */
    drop() {
      presses = [];
    },
    clear() {
      held = [];
      presses = [];
    },
  };
}
