import { attentive, bindInput, gamepads } from "./controls.ts";

const directions = ["up", "down", "left", "right"] as const;
type Direction = (typeof directions)[number];

const opposite = { up: "down", down: "up", left: "right", right: "left" } as const;

// KeyboardEvent.code values in the order of `directions`.
const arrows = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
const wasd = ["KeyW", "KeyS", "KeyA", "KeyD"];
const layouts = { arrows: [arrows], wasd: [wasd], both: [arrows, wasd] };

/** Limit a vector to length 1. */
export function limit(x: number, y: number) {
  const scale = 1 / Math.max(1, Math.hypot(x, y));
  return { x: x * scale, y: y * scale };
}

export function checkDeadZone(deadZone = 0.2) {
  if (!(deadZone >= 0 && deadZone < 1))
    throw new RangeError("Use a dead zone from 0 up to, but not including, 1.");
  return deadZone;
}

/**
 * Read one stick of the first standard gamepad. Axis 0 starts the left stick and axis 2 the right stick.
 * A stick already pushed at binding, at `settle` or when the page gets attention must return to its centre first.
 */
export function bindStick(doc: Document, axis: 0 | 2, deadZone: number, signal: AbortSignal) {
  const view = doc.defaultView;
  let waiting = false;
  function push() {
    const pad = view && gamepads(view).find(({ mapping }) => mapping === "standard");
    const x = pad?.axes[axis] || 0;
    const y = pad?.axes[axis + 1] || 0;
    return Math.hypot(x, y) > deadZone ? { x, y } : null;
  }
  function settle() {
    waiting = !!push();
  }
  settle();
  view?.addEventListener("focus", settle, { signal });
  doc.addEventListener("visibilitychange", settle, { signal });
  return {
    settle,
    /** The push outside the dead zone, or null. Call it on every read, so it sees a centred stick. */
    read() {
      const now = push();
      if (!now) waiting = false;
      return waiting || signal.aborted || !attentive(doc) ? null : now;
    },
  };
}

/**
 * Turn held keys, held buttons, short taps and a gamepad's left stick into one direction per read.
 * The keys follow the buttons: a disabled, `hidden` or inert button turns off its keys and its side of the stick.
 */
export function bindMovement(options: {
  up: HTMLButtonElement;
  down: HTMLButtonElement;
  left: HTMLButtonElement;
  right: HTMLButtonElement;
  /** Physical keys, by KeyboardEvent.code. The default is "both". */
  keys?: "both" | "arrows" | "wasd";
  /** Ignore the stick up to this distance from its centre. The default is 0.2. */
  deadZone?: number;
}) {
  const { keys = "both" } = options;
  const deadZone = checkDeadZone(options.deadZone);
  if (!Object.hasOwn(layouts, keys))
    throw new RangeError('Use "both", "arrows" or "wasd" for the movement keys.');

  const held = new Set<Direction>();
  const taps = new Set<Direction>();
  const input = bindInput(
    directions.map((direction, i) => ({
      button: options[direction],
      codes: layouts[keys].map(codes => codes[i] ?? ""),
      hold(on: boolean) {
        if (!on) {
          held.delete(direction);
          return;
        }
        held.add(direction);
        // Keep the last tap on each axis until the next read.
        taps.delete(opposite[direction]);
        taps.add(direction);
      },
    })),
    {
      reset: drop,
      command: () => taps.clear(),
    },
  );
  const stick = bindStick(options.up.ownerDocument, 0, deadZone, input.signal);
  function drop() {
    taps.clear();
    stick.settle();
  }

  function readStick(push: ReturnType<typeof stick.read>) {
    if (!push) return { x: 0, y: 0 };
    const open = new Set(directions.filter(direction => input.allowed(options[direction])));
    if (!open.size) stick.settle();
    const x = open.has(push.x < 0 ? "left" : "right") ? push.x : 0;
    const y = open.has(push.y < 0 ? "up" : "down") ? push.y : 0;
    return limit(x, y);
  }
  function axis(negative: Direction, positive: Direction) {
    const source = held.has(negative) || held.has(positive) ? held : taps;
    return Number(source.has(positive)) - Number(source.has(negative));
  }
  return {
    /** The direction now, with taps since the last read. Right and down are positive. */
    read(): { x: number; y: number } {
      // See a centred stick even while keys win, so its next push counts.
      const push = stick.read();
      // A dialog can open, or a button turn off, during a hold. No event reports that.
      for (const direction of new Set([...held, ...taps])) {
        if (input.allowed(options[direction])) continue;
        input.release(options[direction]);
        taps.delete(direction);
      }
      if (!held.size && !taps.size) return readStick(push);
      const move = limit(axis("left", "right"), axis("up", "down"));
      taps.clear();
      return move;
    },
    /** Drop all input. A key, button or stick still held must be released before it counts again. */
    clear() {
      input.release();
      drop();
    },
    unbind() {
      input.unbind();
      taps.clear();
    },
  };
}
