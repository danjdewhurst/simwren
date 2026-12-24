type Direction = "up" | "down" | "left" | "right";

const opposite: Record<Direction, Direction> = { up: "down", down: "up", left: "right", right: "left" };

/**
 * Turn presses and holds into steps: one tile for each press, then more tiles while the direction stays down.
 * Other actions can wait in the same line. A burst longer than `limit` would move the player after they stop,
 * so more presses do not count.
 */
export function walkInput<Action extends string = never>(repeatMs = 250, limit = 3) {
  // The latest direction is first.
  let held: Direction[] = [];
  let presses: (Direction | Action)[] = [];
  let since = 0;
  const release = (direction: Direction) => {
    held = held.filter(other => other !== direction);
  };
  const tap = (press: Direction | Action) => {
    if (presses.length < limit) presses.push(press);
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

/** Bind a direction button for `bindControls`. `step` runs after each press and can send it. */
export function walkControl(
  button: HTMLButtonElement,
  direction: Direction,
  walk: Pick<ReturnType<typeof walkInput<never>>, "press" | "release" | "tap">,
  step: () => void,
) {
  // A hold already takes the first step, so the click that follows it must not take another one. The click of a
  // pointer comes after its release. The click of a shortcut comes in the same task.
  let pointed = false;
  let pointerClick = false;
  let shortcut = false;
  button.addEventListener("pointerdown", () => {
    pointed = true;
  });
  button.addEventListener("click", event => {
    pointerClick = pointed && event.detail > 0;
    pointed = false;
  });
  return {
    button,
    hold(down: boolean) {
      if (!down) return walk.release(direction);
      walk.press(direction, performance.now());
      step();
      shortcut = true;
      queueMicrotask(() => {
        shortcut = false;
      });
    },
    // Enter, Space, assistive technology and a second key for a held direction take one step.
    run() {
      if (pointerClick || shortcut) return;
      walk.tap(direction);
      step();
    },
  };
}
