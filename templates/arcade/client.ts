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

/** `ready` returns false for an action that `legal` in game.ts would refuse. */
export function play(
  actions: [string, string, Move][],
  draw: (state: State) => string,
  ready: (state: State, move: Move) => boolean = () => true,
) {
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
  // The exported file draws during connect, so create the buttons first.
  const buttons = actions.map(([key, label, move]) => {
    const button = document.createElement("button");
    button.textContent = label + " · " + key.toUpperCase();
    button.onclick = () => press(move);
    controls.append(button);
    return { key, button, move };
  });
  const room = connect<State, Move>(
    snapshot => {
      const { state, ack = sent } = snapshot;
      // A private room has a new epoch after a reconnect. The old connection never answers.
      const current = "epoch" in snapshot && snapshot.epoch;
      if (epoch !== current) clear();
      epoch = current;
      if (ack >= sent) {
        // A frame from before a restart can still show the old result. Keep the presses that follow the restart.
        if (state.result !== "play") waiting.length = 0;
        sent = 0;
        next();
      }
      const info = draw(state);
      const message =
        state.result === "play"
          ? info
          : `${state.result === "won" ? "Victory!" : "Defeat."} ${info} · R to retry`;
      if (status.textContent !== message) status.textContent = message;
      const focused = document.activeElement;
      for (const { button, move } of buttons)
        button.disabled = state.result !== "play" || !ready(state, move);
      // A disabled button drops the keyboard focus. Move it to an action that still works.
      if (state.result === "play" && buttons.some(({ button }) => button === focused && button.disabled))
        buttons.find(({ button }) => !button.disabled)?.button.focus();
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
  document.addEventListener("keydown", event => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
    const key = event.key.toLowerCase();
    if (key === "r") return reset.click();
    const action = buttons.find(entry => entry.key === key);
    // A move on its way can make the action ready, such as wood before the fire. The rules decide.
    if (action && (sent || !action.button.disabled)) press(action.move);
  });
}
