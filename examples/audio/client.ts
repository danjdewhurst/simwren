import { type Assets, openAssets } from "simwren/assets";
import { type AudioProblem, createAudio } from "simwren/audio";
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
const note = element("#sound-note");
const soundOn = element<HTMLButtonElement>("#sound-on");
const mute = element<HTMLButtonElement>("#mute");
const sliders = {
  music: element<HTMLInputElement>("#music"),
  effects: element<HTMLInputElement>("#effects"),
};
const levels = { music: element("#music-level"), effects: element("#effects-level") };

// Sound is optional. If the asset list fails, every clip reports a problem and the game still runs.
const assets: Pick<Assets, "audio"> = await openAssets().catch(error => ({
  audio: () => Promise.reject(error),
}));
let problem: AudioProblem | null = null;
const audio = createAudio(assets, {
  music: Number(sliders.music.value) / 100,
  effects: Number(sliders.effects.value) / 100,
  onproblem: next => {
    problem = next;
    queueMicrotask(showSound);
  },
  onchange: () => showSound(),
});

function showSound() {
  const running = audio.status === "running";
  // A problem stays visible until sound runs or the failed track plays, or until the next tap.
  if (problem?.code === "blocked" ? running : problem?.asset === audio.playing) problem = null;
  soundOn.hidden = audio.status === "closed" || audio.status === "unavailable" || (running && !problem);
  soundOn.textContent = running ? "Retry sound" : "Sound on";
  let text = "Sound is off. Tap Sound on or any button.";
  if (running) text = audio.muted ? "Sound muted." : `Music: ${audio.playing ?? "none"}.`;
  if (audio.status === "unavailable") text = "Sound is unavailable in this browser.";
  if (problem) text = problem.message;
  if (note.textContent !== text) note.textContent = text;
  mute.textContent = audio.muted ? "Unmute" : "Mute";
  mute.setAttribute("aria-pressed", String(audio.muted));
  for (const channel of ["music", "effects"] as const) {
    levels[channel].textContent = `${Math.round(audio.volume(channel) * 100)}%`;
  }
}
showSound();

// Browsers allow sound only after a tap, click or key press. Every control asks again.
function enableSound() {
  problem = null;
  void audio.unlock();
}
soundOn.onclick = enableSound;
mute.onclick = () => {
  enableSound();
  audio.mute(!audio.muted);
};
for (const channel of ["music", "effects"] as const) {
  sliders[channel].oninput = () => audio.setVolume(channel, Number(sliders[channel].value) / 100);
}
// Keep the sound when the page enters the back-forward cache. Close it when the page unloads.
addEventListener("pagehide", event => {
  if (!event.persisted) void audio.close();
});

let latest: State | undefined;
const room = connect<State, Move>(
  ({ slot, connected, state }) => {
    // Sound follows the snapshot: a chime for each taken light and one track per scene.
    if (latest && latest.match === state.match && state.lights < latest.lights) void audio.effect("chime");
    void audio.music(state.winner === null ? "theme" : "finale");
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
    void audio.music(null);
  },
);

function send(take: Move["take"]) {
  enableSound();
  if (latest) room.send({ match: latest.match, step: latest.step, take });
}
one.onclick = () => send(1);
two.onclick = () => send(2);
restart.onclick = () => send("restart");
document.addEventListener("keydown", event => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target instanceof HTMLInputElement) return;
  if (event.key === "1") one.click();
  if (event.key === "2") two.click();
  if (event.key === "m") mute.click();
});
