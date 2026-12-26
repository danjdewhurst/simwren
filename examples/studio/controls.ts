import { bindControls } from "../../src/client/ui/controls.ts";
import { bindMovement } from "../../src/client/ui/movement.ts";
import type { PlayerCommand as Command } from "./player-game.ts";
import type { Choice } from "./panels.ts";
import type { Level } from "../../src/level3d.ts";
import type { State } from "./game.ts";

type Action = "retry" | "restart" | "again" | Choice;

/** Turn a movement direction into the nearest of the eight steps that the rules accept. */
export function step({ x, y }: { x: number; y: number }) {
  // An axis counts from 22.5 degrees off the other one.
  const least = Math.hypot(x, y) * Math.sin(Math.PI / 8);
  const axis = (value: number) => (Math.abs(value) > least ? Math.sign(value) : 0);
  return { x: axis(x), z: axis(y) };
}

/** Collect the input of one seat. A panel choice or a reset replaces the movement of one tick. */
function seat(movement: { read(): { x: number; y: number }; clear(): void; unbind(): void }) {
  let action: Action | undefined;
  return {
    command() {
      if (action) {
        const input = action;
        action = undefined;
        return input;
      }
      return step(movement.read());
    },
    resetInput() {
      movement.clear();
      action = undefined;
    },
    select(value?: Action) {
      action = value;
    },
    unbind: movement.unbind,
  };
}

function padButton(pad: ParentNode, direction: string) {
  const button = pad.querySelector<HTMLButtonElement>(`[data-dir="${direction}"]`);
  if (!button) throw new Error("Missing movement button");
  return button;
}

/** The first seat: keys, on-screen buttons and the gamepad, with Retry and Restart for both seats. */
export function controls(active: () => boolean, keys: "both" | "wasd" = "both", pad: ParentNode = document) {
  const [up, left, down, right] = ["w", "a", "s", "d"].map(key => padButton(pad, key));
  if (!up || !left || !down || !right) throw new Error("Missing movement button");
  const first = seat(bindMovement({ up, down, left, right, keys }));
  const buttons = (["retry", "restart"] as const).flatMap(key => {
    const button = document.getElementById(key);
    if (!button) return [];
    button.onclick = () => {
      if (active()) first.select(key);
    };
    return button;
  });
  return {
    ...first,
    checkpoint(enabled: boolean) {
      for (const button of buttons) button.hidden = !enabled;
    },
    unbind() {
      first.unbind();
      for (const button of buttons) button.onclick = null;
    },
  };
}

/** The second seat on the same computer: arrow keys and its own buttons. It never reads a gamepad. */
export function secondControls(pad: ParentNode) {
  const directions = [
    { button: padButton(pad, "w"), code: "ArrowUp", axis: "y", sign: -1 },
    { button: padButton(pad, "a"), code: "ArrowLeft", axis: "x", sign: -1 },
    { button: padButton(pad, "s"), code: "ArrowDown", axis: "y", sign: 1 },
    { button: padButton(pad, "d"), code: "ArrowRight", axis: "x", sign: 1 },
  ] as const;
  const held = new Set<(typeof directions)[number]>();
  // A short tap can start and end between two ticks. Keep the last one on each axis.
  const taps = { x: 0, y: 0 };
  const bind = () =>
    bindControls(
      directions.map(direction => ({
        button: direction.button,
        codes: [direction.code],
        hold(on: boolean) {
          if (on) {
            held.add(direction);
            taps[direction.axis] = direction.sign;
          } else held.delete(direction);
        },
      })),
    );
  let unbind = bind();
  function drop() {
    held.clear();
    taps.x = taps.y = 0;
  }
  // The binding ends every hold here, but a tap that no tick has read would still move the player.
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  window.addEventListener("blur", drop, options);
  window.addEventListener("pagehide", drop, options);
  document.addEventListener("visibilitychange", drop, options);
  return seat({
    read() {
      if (document.querySelector("dialog[open]")) drop();
      const move = { ...taps };
      // A held direction replaces the tap on its own axis only.
      for (const { axis } of held) move[axis] = 0;
      for (const { axis, sign } of held) move[axis] += sign;
      taps.x = taps.y = 0;
      return move;
    },
    /** A new binding ignores a key or button that is still down. */
    clear() {
      unbind();
      drop();
      unbind = bind();
    },
    unbind() {
      listeners.abort();
      unbind();
      drop();
    },
  });
}

/** The gems and the time left, if a rule uses them. A won level with an exit no longer runs its rules. */
function ruleProgress(map: Level, state: State) {
  const events = map.rules?.handlers.map(h => h.on) ?? [];
  const gems = events.some(on => "gems" in on)
    ? " · " + state.collected.filter(Boolean).length + " / " + map.gems.length + " gems"
    : "";
  if (state.checkpoint?.unlocked) return gems;
  // The game runs 20 ticks per second.
  const elapsed = (state.custom?.ticks ?? 0) / 20;
  const next = Math.min(...events.flatMap(on => ("seconds" in on && on.seconds > elapsed ? on.seconds : [])));
  if (next === Infinity) return gems;
  const left = Math.ceil(next - elapsed);
  return gems + " · " + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + " left";
}

export function score(map: Level, state: State, slot?: number) {
  const sky = state.environment;
  const goals = map.objects.flatMap((p, i) => (p.role === "objective" ? [state.objects[i]?.active] : []));
  const progress = goals.length
    ? " · " + goals.filter(Boolean).length + "/" + goals.length + " objectives"
    : "";
  return (
    (state.checkpoint ? map.name + " · " + (state.checkpoint.unlocked ? "Exit open · " : "") : "") +
    (slot === undefined ? "" : "P" + (slot + 1) + " · ") +
    (sky ? `Day ${sky.day} · ${sky.season} · ${sky.phase} · ${sky.weather} · ` : "") +
    (state.won
      ? "Level complete!"
      : state.custom?.lost
        ? "Level failed"
        : state.custom
          ? "Custom rules" + ruleProgress(map, state) + progress
          : state.collected.filter(Boolean).length + " / " + map.gems.length + " gems" + progress)
  );
}

// Wait for a panel or checkpoint action to reach a simulation tick before sending movement.
export function networkInput<T extends Command>(command: () => T) {
  let pending = 0;
  return (send: (input: T) => number | false, joined: boolean, ack = 0) => {
    if (ack < pending) return;
    const input = command();
    if (typeof input === "string" || (typeof input === "object" && "scene" in input))
      pending = send(input) || 0;
    else if (!joined || input.x || input.z) send(input);
  };
}
