import { openAssets } from "simwren/assets";
import { connect } from "simwren/client";
import type { Move, State } from "./game.ts";

function element<T extends HTMLElement = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}

const canvas = element<HTMLCanvasElement>("canvas");
const ctx = canvas.getContext("2d");
const count = element("#count");
const status = element("#status");
const one = element<HTMLButtonElement>("#one");
const two = element<HTMLButtonElement>("#two");
const restart = element<HTMLButtonElement>("#restart");
if (!ctx) throw new Error("Canvas 2D is unavailable.");

// Load every declared asset by name before the first draw. The audio context starts after a tap.
const sound = new AudioContext();
const assets = await openAssets();
const [wren, lamps, chime] = await Promise.all([
  assets.image("wren"),
  assets.sheet("lamps"),
  assets.audio("chime", sound),
  assets.font("star"),
]);
// Release images, the font and decoded audio when the page closes. Keep them when the browser
// stores the page in its back-forward cache, because the same page can return without a reload.
addEventListener("pagehide", event => {
  if (event.persisted) return;
  assets.release();
  void sound.close();
});

function draw(state: State, frame: number) {
  ctx?.clearRect(0, 0, canvas.width, canvas.height);
  ctx?.drawImage(wren, 8, 8, 64, 64);
  for (let i = 0; i < state.lights; i++) {
    const { x, y, width, height } = lamps.frame((i + frame) % lamps.count);
    ctx?.drawImage(lamps.image, x, y, width, height, 88 + i * 36, 24, 32, 32);
  }
  count.textContent = `${state.lights} ${state.lights === 1 ? "light" : "lights"} left`;
}

function play() {
  const source = sound.createBufferSource();
  source.buffer = chime;
  source.connect(sound.destination);
  source.start();
}

let latest: State | undefined;
const room = connect<State, Move>(
  ({ slot, connected, state }) => {
    if (latest?.winner === null && state.winner === slot) play();
    latest = state;
    const ready = connected.every(Boolean);
    const playing = state.winner === null;
    const canTake = ready && playing && slot === state.turn;
    const result = state.winner === slot ? "You won!" : "Your rival won.";
    const turn = canTake ? "Your turn" : "Rival’s turn";
    const message = ready ? (playing ? turn : result) : "Open a second tab to play.";
    const label = `Player ${slot + 1} · ${message}`;
    if (status.textContent !== label) status.textContent = label;
    draw(state, state.step);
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
  void sound.resume();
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
