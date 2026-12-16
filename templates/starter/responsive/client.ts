import { connect } from "simwren/client";
import type { Move, State } from "./game.ts";

function element<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}

function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

const canvas = element<HTMLCanvasElement>("canvas");
const context = canvas.getContext("2d");
if (!context) throw new Error("This game needs a 2D canvas.");
const count = element("#count");
const status = element("#status");
const players = [element("#first"), element("#second")];
const scores = [element("#score1"), element("#score2")];
const one = element<HTMLButtonElement>("#one");
const two = element<HTMLButtonElement>("#two");
const restart = element<HTMLButtonElement>("#restart");

// Replace this renderer for a new game. CSS scales the whole coordinate space.
function draw(ctx: CanvasRenderingContext2D, state: State) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#fff39e";
  ctx.shadowColor = "#ffb547";
  ctx.shadowBlur = 38;
  ctx.font = "126px system-ui";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let i = 0; i < state.lights; i++) {
    const top = i < 6;
    const column = top ? i - 2.5 : i - 8;
    ctx.fillText("✦", width / 2 + column * 188, height * (top ? 0.28 : 0.72));
  }
  setText(count, `${state.lights} ${state.lights === 1 ? "light" : "lights"} left`);
}

let latest: State | undefined;
const room = connect<State, Move>(
  ({ slot, connected, state }) => {
    draw(context, state);
    latest = state;
    players.forEach((player, index) => {
      setText(player, `Player ${index + 1}${index === slot ? " (you)" : ""}`);
    });
    scores.forEach((score, index) => {
      setText(score, state.winner === index ? "1" : "0");
    });
    const ready = connected.every(Boolean);
    const playing = state.winner === null;
    const canTake = ready && playing && slot === state.turn;
    const result = state.winner === slot ? "You won!" : "Your rival won.";
    const turn = canTake ? "Your turn" : "Rival’s turn";
    const message = ready ? (playing ? turn : result) : "Open a second tab to play.";
    setText(status, message);
    one.disabled = !canTake;
    two.disabled = !canTake || state.lights < 2;
    one.hidden = two.hidden = !playing;
    restart.hidden = playing;
  },
  reason => {
    status.textContent = reason === "full" ? "Room full" : "Disconnected. Reload to join.";
    one.disabled = two.disabled = restart.disabled = true;
  },
);

function send(take: Move["take"]) {
  if (latest) room.send({ match: latest.match, step: latest.step, take });
}
one.onclick = () => send(1);
two.onclick = () => send(2);
restart.onclick = () => send("restart");
document.addEventListener("keydown", event => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === "1") one.click();
  if (event.key === "2") two.click();
});
