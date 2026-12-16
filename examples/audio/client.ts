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
const panel = element<HTMLFieldSetElement>("#sound");
const note = element("#sound-note");
const soundOn = element<HTMLButtonElement>("#sound-on");
const mute = element<HTMLButtonElement>("#mute");
const sliders = {
  music: element<HTMLInputElement>("#music"),
  effects: element<HTMLInputElement>("#effects"),
};
const levels = { music: element("#music-level"), effects: element("#effects-level") };

// The player's sound choice from the last visit. Sound stays off until the player turns it on.
// Storage can fail, for example in a private window, so the page then uses the defaults.
const saved = "last-light-sound";
const choice = { on: false, muted: false, music: 0.5, effects: 0.8 };
try {
  const stored: unknown = JSON.parse(localStorage.getItem(saved) ?? "null");
  if (stored && typeof stored === "object") {
    const { on, muted, music, effects } = stored as Record<string, unknown>;
    const volume = (value: unknown) => typeof value === "number" && value >= 0 && value <= 1;
    choice.on = on === true;
    choice.muted = muted === true;
    if (volume(music)) choice.music = music as number;
    if (volume(effects)) choice.effects = effects as number;
  }
} catch {
  // Keep the defaults.
}
function save() {
  try {
    const { muted } = audio;
    const music = audio.volume("music");
    const effects = audio.volume("effects");
    localStorage.setItem(saved, JSON.stringify({ on: choice.on, muted, music, effects }));
  } catch {
    // The choice lasts until the page closes.
  }
}

// Join before the asset list arrives. Sound is optional: if the list fails, each clip reports a problem.
const list = openAssets();
list.catch(() => undefined);
const assets: Pick<Assets, "audio"> = {
  audio: (name, context) => list.then(all => all.audio(name, context)),
};

let problem: AudioProblem | null = null;
let fresh = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const audio = createAudio(assets, {
  music: choice.music,
  effects: choice.effects,
  muted: choice.muted,
  onproblem: next => {
    // Keep technical details out of the live region.
    if (next.code === "unavailable") console.warn(next.message, next.cause);
    problem = next;
    fresh = true;
    queueMicrotask(showSound);
  },
  onchange: () => showSound(),
});
for (const channel of ["music", "effects"] as const) {
  sliders[channel].value = String(Math.round(audio.volume(channel) * 100));
}

function noteText() {
  const state = audio.status;
  if (state === "unavailable") return "Sound is unavailable. The game continues without it.";
  if (state === "closed") return "Sound is off.";
  if (problem?.code === "blocked") return problem.message;
  if (problem) return `Cannot play “${problem.asset}”. The game continues without it.`;
  if (!choice.on) return "Sound is off. Select Sound on to play music and effects.";
  // The Sound on button shows in this state, so the note names it.
  if (state !== "running") return "Select Sound on to start sound.";
  return audio.muted ? "Sound muted." : `Music: ${audio.playing ?? "none"}.`;
}

function showSound() {
  const state = audio.status;
  const running = state === "running";
  // A problem stays until sound runs or the failed track plays, or until the next input.
  if (problem?.code === "blocked" ? running : problem?.asset != null && problem.asset === audio.playing) {
    problem = null;
  }
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && panel.contains(active);
  panel.disabled = state === "unavailable";
  const hide = state === "unavailable" || state === "closed" || (choice.on && running && !problem);
  // A hidden or disabled control loses focus to the page. Keep the keyboard user in the sound controls,
  // or in the game controls when the sound controls are disabled.
  if (panel.disabled && inside) {
    [one, two, restart].find(button => !button.disabled && !button.hidden)?.focus();
  } else if (hide && active === soundOn) mute.focus();
  soundOn.hidden = hide;
  soundOn.textContent = choice.on && running ? "Retry sound" : "Sound on";
  mute.setAttribute("aria-pressed", String(audio.muted));
  for (const channel of ["music", "effects"] as const) {
    levels[channel].textContent = `${Math.round(audio.volume(channel) * 100)}%`;
  }
  const text = noteText();
  if (fresh) {
    // Clear the live region first, so a screen reader announces a repeated problem again.
    fresh = false;
    note.textContent = "";
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      note.textContent = noteText();
    }, 100);
  } else if (!timer && note.textContent !== text) note.textContent = text;
}
showSound();

let scene: string | null = null;
let latest: State | undefined;

// Browsers allow sound only after an input event. After the player turns sound on, each button and
// shortcut asks the browser again while sound does not run. The sliders do not. An unlock also loads a
// failed clip again, so only Sound on and Retry sound do that while sound runs.
function wakeSound() {
  if (!choice.on || audio.status === "running") return;
  problem = null;
  void audio.unlock();
}
soundOn.onclick = () => {
  choice.on = true;
  save();
  problem = null;
  void audio.unlock();
  void audio.music(scene);
  showSound();
};
mute.onclick = () => {
  wakeSound();
  audio.mute(!audio.muted);
  save();
};
for (const channel of ["music", "effects"] as const) {
  sliders[channel].oninput = () => {
    audio.setVolume(channel, Number(sliders[channel].value) / 100);
    save();
  };
}
// Keep the sound when the page enters the back-forward cache. Close it when the page unloads.
addEventListener("pagehide", event => {
  if (!event.persisted) void audio.close();
});

const room = connect<State, Move>(
  ({ slot, connected, state }) => {
    // Sound follows the snapshot: one track per scene and a chime for each move.
    scene = state.winner === null ? "theme" : "finale";
    if (latest && (latest.match !== state.match || latest.winner !== state.winner)) audio.stopEffects();
    if (choice.on) {
      if (latest && latest.match === state.match && state.lights < latest.lights) void audio.effect("chime");
      void audio.music(scene);
    }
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
    scene = null;
    void audio.music(null);
  },
);

function send(take: Move["take"]) {
  wakeSound();
  if (latest) room.send({ match: latest.match, step: latest.step, take });
}
one.onclick = () => send(1);
two.onclick = () => send(2);
restart.onclick = () => send("restart");
document.addEventListener("keydown", event => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.target instanceof HTMLInputElement) return;
  const key = event.key.toLowerCase();
  if (key === "1") one.click();
  if (key === "2") two.click();
  if (key === "m" && !panel.disabled) mute.click();
});
