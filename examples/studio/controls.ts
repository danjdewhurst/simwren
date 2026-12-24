import { bindMovement } from "../../src/client/ui/movement.ts";
import type { PlayerCommand as Command } from "./player-game.ts";
import type { Choice } from "./panels.ts";
import type { Level } from "../../src/level3d.ts";
import type { State } from "./game.ts";

/** Turn a movement direction into the nearest of the eight steps that the rules accept. */
export function step({ x, y }: { x: number; y: number }) {
  // An axis counts from 22.5 degrees off the other one.
  const least = Math.hypot(x, y) * Math.sin(Math.PI / 8);
  const axis = (value: number) => (Math.abs(value) > least ? Math.sign(value) : 0);
  return { x: axis(x), z: axis(y) };
}

export function controls(active: () => boolean) {
  function pad(direction: string) {
    const button = document.querySelector<HTMLButtonElement>(`[data-dir="${direction}"]`);
    if (!button) throw new Error("Missing movement button");
    return button;
  }
  const movement = bindMovement({ up: pad("w"), down: pad("s"), left: pad("a"), right: pad("d") });
  let action: "retry" | "restart" | Choice | undefined;
  const buttons = (["retry", "restart"] as const).flatMap(key => {
    const button = document.getElementById(key);
    if (!button) return [];
    button.onclick = () => {
      if (active()) action = key;
    };
    return button;
  });
  function checkpoint(enabled: boolean) {
    for (const button of buttons) button.hidden = !enabled;
    if (!enabled && typeof action === "string") action = undefined;
  }
  function command() {
    if (action) {
      const input = action;
      action = undefined;
      return input;
    }
    return step(movement.read());
  }
  function resetInput() {
    movement.clear();
    action = undefined;
  }
  return {
    resetInput,
    command,
    checkpoint,
    select(value?: Choice) {
      action = value;
    },
  };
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
          ? "Custom rules" + progress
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
