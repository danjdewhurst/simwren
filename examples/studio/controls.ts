import type { PlayerCommand as Command } from "./player-game.ts";
import type { Choice } from "./panels.ts";
import type { Level } from "../../src/level3d.ts";
import type { State } from "./game.ts";
export function controls(active: () => boolean) {
  const held = new Set<string>();
  const keys = new Map([
    ["arrowup", "w"],
    ["arrowdown", "s"],
    ["arrowright", "d"],
    ["arrowleft", "a"],
  ]);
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
    return move();
  }
  function move() {
    const axis = (p: string, n: string) => Number(held.has(p)) - Number(held.has(n));
    return { x: axis("d", "a"), z: axis("s", "w") };
  }
  window.onkeydown = e => {
    if (!active()) return;
    const key = e.key.toLowerCase();
    held.add(keys.get(key) ?? key);
  };
  window.onkeyup = e => {
    const key = e.key.toLowerCase();
    held.delete(keys.get(key) ?? key);
  };
  window.onblur = () => held.clear();
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-dir]")) {
    const key = button.dataset.dir ?? "";
    button.onpointerdown = e => {
      button.setPointerCapture(e.pointerId);
      held.add(key);
    };
    button.onlostpointercapture = () => held.delete(key);
  }
  function resetInput() {
    held.clear();
    action = undefined;
  }
  return {
    move,
    resetInput,
    command,
    held,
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
