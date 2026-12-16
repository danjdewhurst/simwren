import { connect } from "simwren/client";
import { bindControls, canvas2d, scoreboard } from "simwren/ui";
import type { Move, State } from "./game.ts";

function element<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}

const art = canvas2d(element<HTMLCanvasElement>("canvas"));
const count = element("#count");
const status = element("#status");
const show = scoreboard(element("#scores"), status);
const one = element<HTMLButtonElement>("#one");
const two = element<HTMLButtonElement>("#two");
const restart = element<HTMLButtonElement>("#restart");

// Replace this renderer for a new game. CSS scales the whole coordinate space.
function draw(state: State) {
  const { width, height } = art.ctx.canvas;
  art.clear();
  art.ctx.shadowColor = "#ffb547";
  art.ctx.shadowBlur = 38;
  for (let i = 0; i < state.lights; i++) {
    const top = i < 6;
    const column = top ? i - 2.5 : i - 8;
    art.text("✦", width / 2 + column * 188, height * (top ? 0.28 : 0.72), "126px system-ui", "#fff39e");
  }
  const text = `${state.lights} ${state.lights === 1 ? "light" : "lights"} left`;
  if (count.textContent !== text) count.textContent = text;
}

let latest: State | undefined;
const room = connect<State, Move>(
  snapshot => {
    const { slot, connected, state } = snapshot;
    draw(state);
    latest = state;
    const ready = connected.every(Boolean);
    const playing = state.winner === null;
    const canTake = ready && playing && slot === state.turn;
    show(snapshot, {
      scores: connected.map((_, i) => Number(state.winner === i)),
      winner: state.winner,
      turn: state.turn,
      message: ready ? undefined : "Open a second tab to play.",
    });
    one.disabled = !canTake;
    two.disabled = !canTake || state.lights < 2;
    restart.hidden = playing;
    restart.disabled = !ready || playing;
  },
  reason => {
    status.textContent = reason === "full" ? "Room full" : "Disconnected. Reload to join.";
    one.disabled = two.disabled = restart.disabled = true;
  },
);

function send(take: Move["take"]) {
  if (latest) room.send({ match: latest.match, step: latest.step, take });
}
// A click, a tap, a shortcut or a standard gamepad button sends the same move once.
bindControls([
  { button: one, key: "1", gamepad: 14, run: () => send(1) },
  { button: two, key: "2", gamepad: 15, run: () => send(2) },
  { button: restart, gamepad: 0, run: () => send("restart") },
]);
