import { connect } from "simwren/client";
import type { Move, State } from "./game.ts";

function element<T extends HTMLElement = HTMLElement>(id: string) {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing #" + id);
  return node as T;
}

function label(id: string, value: string) {
  const node = element(id);
  if (node.textContent !== value) node.textContent = value;
}

const directions = ["north", "east", "south", "west"] as const;
const controls = directions.map(direction => ({
  direction,
  button: element<HTMLButtonElement>(direction),
}));
const lanterns = document.querySelectorAll(".lantern");
const shores = ["West shore", "East shore"];
let latest: State | undefined;

function message(state: State, slot: number, ready: boolean) {
  if (!ready) return "Open a second tab to start.";
  if (!state.targets) return "You both won! Reload to play again.";
  const choice = state.choices[slot];
  if (choice && choice !== state.targets[slot]) return "Wrong direction. Try another.";
  if (choice) return "Correct! Wait for your partner.";
  return "Beacon " + (state.score + 1) + " · Choose your direction.";
}

const room = connect<State, Move>(
  ({ slot, connected, state }) => {
    const ready = connected.every(Boolean);
    latest = ready && state.targets ? state : undefined;
    label("slot", String(slot));
    label("score", String(state.score));
    label("phase", !ready ? "waiting" : state.targets ? "playing" : "won");
    label("status", message(state, slot, ready));
    lanterns.forEach((node, i) => {
      node.classList.toggle("lit", i < state.score);
    });
    for (const i of [0, 1]) {
      const choice = state.choices[i];
      const target = state.targets?.[i];
      label("shore" + i, shores[i] + (slot === i ? " · You" : ""));
      label("target" + i, target ?? "All lit");
      label("choice" + i, !target ? "Victory" : "Set: " + (choice ?? "—") + (choice === target ? " ✓" : ""));
      element("keeper" + i).classList.toggle("mine", slot === i);
    }
    for (const { button, direction } of controls) {
      button.disabled = !latest;
      button.setAttribute("aria-pressed", String(state.choices[slot] === direction));
    }
  },
  reason => {
    latest = undefined;
    label("phase", "waiting");
    label("status", reason === "full" ? "Room full." : "Disconnected. Reload to join.");
    for (const { button } of controls) button.disabled = true;
  },
);

for (const { button, direction } of controls) {
  // Native Enter repeats can otherwise submit a fresh command for the next stage.
  button.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  });
  button.onclick = () => {
    if (latest) room.send({ match: latest.match, stage: latest.score, direction });
  };
}

document.addEventListener("keydown", event => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
  const arrows = ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"];
  controls.forEach(({ button, direction }, i) => {
    if (event.key === arrows[i] || event.key.toLowerCase() === direction[0]) {
      event.preventDefault();
      button.click();
    }
  });
});
