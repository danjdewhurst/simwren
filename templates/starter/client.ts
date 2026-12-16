import { connect } from "simwren/client";
import type { Move, State } from "./game.ts";

function element<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}

const lights = element("#lights");
const count = element("#count");
const status = element("#status");
const one = element<HTMLButtonElement>("#one");
const two = element<HTMLButtonElement>("#two");
const restart = element<HTMLButtonElement>("#restart");

let latest: State | undefined;
const room = connect<State, Move>(
  ({ slot, connected, state }) => {
    latest = state;
    const ready = connected.every(Boolean);
    const playing = state.winner === null;
    const canTake = ready && playing && slot === state.turn;
    const result = state.winner === slot ? "You won!" : "Your rival won.";
    const turn = canTake ? "Your turn" : "Rival’s turn";
    const message = ready ? (playing ? turn : result) : "Open a second tab to play.";
    const label = `Player ${slot + 1} · ${message}`;
    if (status.textContent !== label) status.textContent = label;
    lights.textContent = "✦".repeat(state.lights);
    count.textContent = `${state.lights} ${state.lights === 1 ? "light" : "lights"} left`;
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
one.onclick = () => send(1);
two.onclick = () => send(2);
restart.onclick = () => send("restart");
document.addEventListener("keydown", event => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === "1") one.click();
  if (event.key === "2") two.click();
});
