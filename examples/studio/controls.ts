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
  return { move, held };
}
export function score(map: Level, state: State, slot?: number) {
  const goals = map.objects.flatMap((p, i) => (p.role === "objective" ? [state.objects[i]?.active] : []));
  const progress = goals.length
    ? " · " + goals.filter(Boolean).length + "/" + goals.length + " objectives"
    : "";
  return (
    (slot === undefined ? "" : "P" + (slot + 1) + " · ") +
    (state.won
      ? "Level complete!"
      : state.custom?.lost
        ? "Level failed"
        : state.custom
          ? "Custom rules" + progress
          : state.collected.filter(Boolean).length + " / " + map.gems.length + " gems" + progress)
  );
}
