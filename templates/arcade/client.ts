import { connect } from "simwren/client";
import type { Move, State } from "./game.ts";

function required<T>(value: T | null): T {
  if (!value) throw new Error("Check the canvas and controls in index.html.");
  return value;
}
const canvas = required(document.querySelector("canvas"));
const ctx = required(canvas.getContext("2d"));
const status = required(document.querySelector("output"));
const controls = required(document.querySelector("nav"));
const reset = required(document.querySelector<HTMLButtonElement>("#reset"));

function box(x: number, y: number, w: number, h: number, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), w, h);
}

// Each character is one square of the sprite. Dots leave the background visible.
export function sprite(x: number, y: number, rows: string[], palette: Record<string, string>, size = 3) {
  rows.forEach((row, j) => {
    [...row].forEach((key, i) => {
      const color = palette[key];
      if (color) box(x + i * size, y + j * size, size, size, color);
    });
  });
}

export function sky(top: string, bottom: string) {
  const gradient = ctx.createLinearGradient(0, 0, 0, 200);
  gradient.addColorStop(0, top);
  gradient.addColorStop(1, bottom);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 480, 200);
  for (let i = 1; i <= 51; i++) box((i * 73) % 480, (i * i * 13) % 135, i % 3 === 0 ? 2 : 1, 1, "#fffad4aa");
}

export function play(actions: [string, string, Move][], draw: (state: State) => string) {
  // The room keeps one move per tick. Hold up to three quick presses until it handles the last one.
  const waiting: Move[] = [];
  let sent = 0;
  let epoch: unknown;
  function clear() {
    waiting.length = 0;
    sent = 0;
  }
  function next() {
    const move = waiting.shift();
    if (!move) return;
    sent = room.send(move) || 0;
    if (!sent) clear();
  }
  function press(move: Move) {
    if (waiting.length < 3) waiting.push(move);
    if (!sent) next();
  }
  const room = connect<State, Move>(
    snapshot => {
      const { state, ack = sent } = snapshot;
      // A private room has a new epoch after a reconnect. The old connection never answers.
      const current = "epoch" in snapshot && snapshot.epoch;
      if (epoch !== current) clear();
      epoch = current;
      if (state.result !== "play") waiting.length = 0;
      if (ack >= sent) {
        sent = 0;
        next();
      }
      const info = draw(state);
      const message =
        state.result === "play"
          ? info
          : `${state.result === "won" ? "Victory!" : "Defeat."} ${info} · R to retry`;
      if (status.textContent !== message) status.textContent = message;
      for (const button of controls.querySelectorAll("button")) button.disabled = state.result !== "play";
      // A closed match disables every button. A new room on the same page needs Restart again.
      reset.disabled = false;
    },
    reason => {
      clear();
      status.textContent =
        reason === "full"
          ? "Solo seat in use. Close the other tab, then reload."
          : "Disconnected. Reload to play.";
      for (const button of document.querySelectorAll("button")) button.disabled = true;
    },
  );
  reset.onclick = () => {
    waiting.splice(0, waiting.length, "reset");
    next();
  };
  const keys = new Map<string, HTMLButtonElement>([["r", reset]]);
  for (const [key, label, move] of actions) {
    const button = document.createElement("button");
    button.textContent = label + " · " + key.toUpperCase();
    button.onclick = () => press(move);
    controls.append(button);
    keys.set(key, button);
  }
  document.addEventListener("keydown", event => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
    keys.get(event.key.toLowerCase())?.click();
  });
}
