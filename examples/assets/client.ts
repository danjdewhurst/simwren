import { openAssets, type SpriteSheet } from "simwren/assets";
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

// The browser starts the sound after a tap. A browser without Web Audio plays the game without it.
let sound: AudioContext | undefined;
try {
  sound = new AudioContext();
} catch (error) {
  console.warn("Last Light has no sound.", error);
}
let wren: ImageBitmap | undefined;
let lamps: SpriteSheet | undefined;
let chime: AudioBuffer | undefined;
// #status is a live region, so write it only when its words change.
let message = "Connecting…";
let notice = "";
function showStatus() {
  const text = notice ? `${message} · ${notice}` : message;
  if (status.textContent !== text) status.textContent = text;
}

function draw(state: State, frame: number) {
  ctx?.clearRect(0, 0, canvas.width, canvas.height);
  if (wren) ctx?.drawImage(wren, 8, 8, 64, 64);
  for (let i = 0; lamps && i < state.lights; i++) {
    const { x, y, width, height } = lamps.frame((i + frame) % lamps.count);
    ctx?.drawImage(lamps.image, x, y, width, height, 88 + i * 36, 24, 32, 32);
  }
  count.textContent = `${state.lights} ${state.lights === 1 ? "light" : "lights"} left`;
}

function play() {
  if (!sound || !chime) return;
  const source = sound.createBufferSource();
  source.buffer = chime;
  source.connect(sound.destination);
  source.start();
}

// Connect first, so a slow or failed asset never stops the game. The text shows everything that the art shows.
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
    message = `Player ${slot + 1} · ${ready ? (playing ? turn : result) : "Open a second tab to play."}`;
    showStatus();
    draw(state, state.step);
    one.disabled = !canTake;
    two.disabled = !canTake || state.lights < 2;
    restart.hidden = playing;
    restart.disabled = !ready || playing;
  },
  reason => {
    message = reason === "full" ? "Room full" : "Disconnected. Reload to join.";
    showStatus();
    one.disabled = two.disabled = restart.disabled = true;
  },
);

// Load every declared asset by name. If one fails, the game still uses the others.
async function load() {
  const assets = await openAssets();
  // Release images, the font and decoded audio when the page closes. Keep them when the browser
  // stores the page in its back-forward cache, because the same page can return without a reload.
  addEventListener("pagehide", event => {
    if (event.persisted) return;
    assets.release();
    void sound?.close();
  });
  const results = await Promise.allSettled([
    assets.image("wren").then(image => {
      wren = image;
    }),
    assets.sheet("lamps").then(sheet => {
      lamps = sheet;
    }),
    assets.font("star"),
    sound &&
      assets.audio("chime", sound).then(clip => {
        chime = clip;
      }),
  ]);
  if (latest) draw(latest, latest.step);
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
}
load().catch((error: unknown) => {
  console.warn("Last Light cannot load every asset.", error);
  notice = "Some art or sound did not load. The game continues without it.";
  showStatus();
});

function send(take: Move["take"]) {
  void sound?.resume();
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
