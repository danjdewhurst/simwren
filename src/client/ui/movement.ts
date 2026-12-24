import { attentive, bindInput, gamepads } from "./controls.ts";

const directions = ["up", "down", "left", "right"] as const;
type Direction = (typeof directions)[number];

const opposite = { up: "down", down: "up", left: "right", right: "left" } as const;

// KeyboardEvent.code values in the order of `directions`.
const arrows = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
const wasd = ["KeyW", "KeyS", "KeyA", "KeyD"];
const layouts = { arrows: [arrows], wasd: [wasd], both: [arrows, wasd] };

/** Limit a vector to length 1. */
function limit(x: number, y: number) {
  const scale = 1 / Math.max(1, Math.hypot(x, y));
  return { x: x * scale, y: y * scale };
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
  const { keys = "both", deadZone = 0.2 } = options;
  if (!(deadZone >= 0 && deadZone < 1))
    throw new RangeError("Use a dead zone from 0 up to, but not including, 1.");
  if (!Object.hasOwn(layouts, keys))
    throw new RangeError('Use "both", "arrows" or "wasd" for the movement keys.');

  const held = new Set<Direction>();
  const taps = new Set<Direction>();
  const input = bindInput(
    directions.map(direction => ({
      button: options[direction],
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
      codes: new Map(
        layouts[keys].flatMap(codes =>
          directions.map((direction, i) => [codes[i] ?? "", options[direction]] as const),
        ),
      ),
      reset: drop,
      command: () => taps.clear(),
    },
  );
  const { signal } = input;
  const doc = options.up.ownerDocument;
  const view = doc.defaultView;

  // A stick already pushed at binding, after a reset or in a dialog must return to its centre before it counts.
  let waiting = false;
  function stick() {
    const pad = view && gamepads(view).find(({ mapping }) => mapping === "standard");
    const x = pad?.axes[0] || 0;
    const y = pad?.axes[1] || 0;
    return Math.hypot(x, y) > deadZone ? { x, y } : null;
  }
  function settle() {
    waiting = !!stick();
  }
  function drop() {
    taps.clear();
    settle();
  }
  settle();
  view?.addEventListener("focus", settle, { signal });
  doc.addEventListener("visibilitychange", settle, { signal });

  function readStick(push: ReturnType<typeof stick>) {
    if (!push || waiting || signal.aborted || !attentive(doc)) return { x: 0, y: 0 };
    const open = new Set(directions.filter(direction => input.allowed(options[direction])));
    if (!open.size) waiting = true;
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
      const push = stick();
      if (!push) waiting = false;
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
