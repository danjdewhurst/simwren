import { bindControls, playerPreferences, subtitle, type PlayerPreferences } from "simwren/ui";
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

const defaults = {
  controls: {
    one: { key: "1", gamepad: 0, touch: "left" },
    two: { key: "2", gamepad: 1, touch: "right" },
    restart: { key: "r", gamepad: 9, touch: "restart" },
    mute: { key: "m", gamepad: 3, touch: "mute" },
  },
  sound: { on: false, muted: false, music: 0.5, effects: 0.8 },
  subtitles: true,
  subtitleScale: 1,
  reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
  palette: "default",
} satisfies PlayerPreferences;
let profile: ReturnType<typeof playerPreferences> | undefined;
const unsaved = new Map<number, ReturnType<typeof playerPreferences>>();
let activeSlot = -1;
let prefs = structuredClone(defaults) as PlayerPreferences;
let choice = prefs.sound;
function save() {
  Object.assign(choice, {
    muted: audio.muted,
    music: audio.volume("music"),
    effects: audio.volume("effects"),
  });
  commit(prefs);
}

// Join before the asset list arrives. Sound is optional: if the list fails, each clip reports a problem.
// Ask for a failed list again with the next clip, so Retry sound can recover.
let list: Promise<Assets> | undefined;
function openList() {
  list ??= openAssets().catch(error => {
    list = undefined;
    throw error;
  });
  return list;
}
openList().catch(() => undefined);
const assets: Pick<Assets, "audio"> = {
  audio: (name, context) => openList().then(all => all.audio(name, context)),
};

// The open problem of each clip, latest last. Blocked sound has no clip and uses null.
const problems = new Map<string | null, AudioProblem>();
let fresh = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let audio: ReturnType<typeof createAudio>;
let generation = 0;
function startAudio() {
  const current = ++generation;
  void audio?.close();
  problems.clear();
  fresh = false;
  clearTimeout(timer);
  timer = undefined;
  audio = createAudio(assets, {
    music: choice.music,
    effects: choice.effects,
    muted: choice.muted,
    onproblem: next => {
      if (generation !== current) return;
      // Keep technical details out of the live region.
      if (next.code === "unavailable") console.warn(next.message, next.cause);
      problems.delete(next.asset);
      problems.set(next.asset, next);
      fresh = true;
      queueMicrotask(showSound);
    },
    onchange: () => {
      if (generation === current) showSound();
    },
  });
}

function noteText() {
  const state = audio.status;
  const problem = [...problems.values()].at(-1);
  if (state === "unavailable") return "Sound is unavailable. The game continues without it.";
  if (state === "closed") return "Sound is off.";
  if (!choice.on) return "Sound is off. Select Sound on to play music and effects.";
  if (problem?.code === "blocked") return problem.message;
  if (problem) return `Cannot play “${problem.asset}”. The game continues without it.`;
  // The Sound on button shows in this state, so the note names it.
  if (state !== "running") return "Select Sound on to start sound.";
  return audio.muted ? "Sound muted." : `Music: ${audio.playing ?? "none"}.`;
}

function showSound() {
  const state = audio.status;
  const running = state === "running";
  // A problem ends when sound runs or the failed track plays. Retry sound also clears it.
  if (running) problems.delete(null);
  if (audio.playing) problems.delete(audio.playing);
  const active = document.activeElement;
  const inside = active instanceof HTMLElement && panel.contains(active);
  panel.disabled = !profile || state === "unavailable";
  const hide = state === "unavailable" || state === "closed" || (choice.on && running && !problems.size);
  // A hidden or disabled control loses focus to the page. Keep the keyboard user in the sound controls,
  // or in the game controls when the sound controls are disabled.
  if (panel.disabled && inside) {
    document.querySelector<HTMLButtonElement>("#moves button:enabled:not([hidden])")?.focus();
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
function clearProblem(asset: string) {
  if (problems.delete(asset)) showSound();
}
async function playEffect(name: string) {
  // A clip that failed before can load now. Its problem is then over.
  if (await audio.effect(name)) clearProblem(name);
}
panel.disabled = true;
const settings = element("details");
settings.inert = true;

let scene: string | null = null;
let latest: State | undefined;

// Browsers allow sound only after an input event. After the player turns sound on, each button and
// shortcut asks the browser again while sound does not run. The sliders do not. An unlock also loads a
// failed clip again, so only Sound on and Retry sound do that while sound runs.
function wakeSound() {
  if (!choice.on || audio.status === "running") return;
  problems.clear();
  void audio.unlock();
}
soundOn.onclick = () => {
  choice.on = true;
  save();
  problems.clear();
  void audio.unlock();
  void audio.music(scene);
  showSound();
};
function toggleMute() {
  wakeSound();
  audio.mute(!audio.muted);
  save();
}
for (const channel of ["music", "effects"] as const) {
  sliders[channel].oninput = () => {
    audio.setVolume(channel, Number(sliders[channel].value) / 100);
    save();
  };
}
// Keep the sound when the page enters the back-forward cache. Close it when the page unloads.
addEventListener("pagehide", event => {
  if (!event.persisted) void audio?.close();
});

const room = connect<State, Move>(
  ({ slot, connected, state }) => {
    if (!profile) {
      activeSlot = slot;
      profile = unsaved.get(slot) ?? playerPreferences("last-light:" + slot, defaults);
      // Only the first local player inherits the former single-player sound choice.
      if (slot === 0 && !unsaved.has(slot)) {
        try {
          const legacy = localStorage.getItem("last-light-sound");
          if (legacy && !localStorage.getItem("simwren:preferences:last-light:0")) {
            profile.save({ ...defaults, sound: JSON.parse(legacy) });
          }
        } catch {
          // Invalid JSON or denied storage leaves the defaults intact.
        }
      }
      settings.inert = false;
      feedback.textContent = "";
      apply(true);
    }
    const moved = latest && latest.match === state.match && state.lights < latest.lights;
    if (moved && !prefs.reducedMotion)
      lights.animate([{ transform: "translateY(-5px)" }, { transform: "none" }], { duration: 220 });
    if (!latest || latest.match !== state.match || latest.lights !== state.lights) {
      const amount = moved && latest ? latest.lights - state.lights : 0;
      cue =
        amount && latest
          ? {
              speaker: latest.turn === slot ? "You" : "Rival",
              text: `[Chime] Took ${amount}. ${state.winner === null ? "" : "[Finale] Match over."}`.trim(),
            }
          : {
              speaker: "Game",
              text: state.winner === null ? "[Theme] Take the last light to win." : "[Finale] Match over.",
            };
      showCue();
    }
    // Sound follows the snapshot: one track per scene and a chime for each move.
    const next = state.winner === null ? "theme" : "finale";
    // The game no longer needs the old track, so its problem is over too.
    if (scene && scene !== next) clearProblem(scene);
    scene = next;
    if (latest && (latest.match !== state.match || latest.winner !== state.winner)) audio.stopEffects();
    if (choice.on) {
      if (moved) void playEffect("chime");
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
    cue = null;
    showCue();
    scene = null;
    latest = undefined;
    unbind();
    profile = undefined;
    panel.disabled = true;
    settings.inert = true;
    generation++;
    clearTimeout(timer);
    timer = undefined;
    note.textContent = "Sound is off.";
    void audio?.close();
  },
);

function send(take: Move["take"]) {
  wakeSound();
  if (latest) room.send({ match: latest.match, step: latest.step, take });
}
let cue: { speaker: string; text: string } | null = null;
function showCue() {
  subtitle(element("#cue"), prefs, cue);
}
const feedback = element("#feedback");
const select = (id: string) => element<HTMLSelectElement>("#" + id);
const reduce = element<HTMLInputElement>("#reduce");
const captions = element<HTMLInputElement>("#captions");
const actions = { one, two, restart, mute };
const names = Object.keys(actions) as (keyof typeof actions)[];
const run = { one: () => send(1), two: () => send(2), restart: () => send("restart"), mute: toggleMute };
let unbind = () => {};
function commit(next: PlayerPreferences, reset = false) {
  if (!profile) return;
  const { problem, persisted } = reset ? profile.reset() : profile.save(next);
  if (!problem) {
    if (persisted) unsaved.delete(activeSlot);
    else unsaved.set(activeSlot, profile);
  }
  feedback.textContent = problem
    ? `Choose a different ${problem.field}. Two actions cannot share it.`
    : persisted
      ? reset
        ? "Preferences reset."
        : "Preferences saved."
      : "Storage unavailable. Changes last until this tab closes.";
}
function apply(restartAudio = false) {
  if (!profile) return;
  prefs = profile.read();
  choice = prefs.sound;
  if (restartAudio) startAudio();
  if (!choice.on) {
    void audio.music(null);
    audio.stopEffects();
  }
  audio.mute(choice.muted);
  for (const channel of ["music", "effects"] as const) {
    audio.setVolume(channel, choice[channel]);
    sliders[channel].value = String(choice[channel] * 100);
  }
  showSound();
  showCue();
  document.body.dataset.palette = prefs.palette;
  reduce.checked = prefs.reducedMotion;
  if (reduce.checked) for (const animation of lights.getAnimations()) animation.cancel();
  captions.checked = prefs.subtitles;
  select("palette").value = prefs.palette;
  const scale = select("scale");
  if (![...scale.options].some(option => option.value === String(prefs.subtitleScale)))
    scale.add(new Option(Math.round(prefs.subtitleScale * 100) + "%", String(prefs.subtitleScale)));
  scale.value = String(prefs.subtitleScale);
  const controls = prefs.controls as typeof defaults.controls;
  // This example only allows the two move buttons to exchange touch slots.
  if (controls.mute.touch !== "mute" || controls.restart.touch !== "restart") {
    for (const name of names) controls[name].touch = defaults.controls[name].touch;
  }
  const reverse = controls.two.touch === "left";
  select("first").value = reverse ? "two" : "one";
  element("#moves").prepend(...(reverse ? [two, one] : [one, two]));
  element("#keys").textContent = controls.one.key + " or " + controls.two.key;
  element("#mute-hint").textContent = controls.mute.key.toUpperCase();
  unbind();
  unbind = bindControls(
    names.map(name => {
      const { key, gamepad } = controls[name];
      for (const field of ["key", "gamepad"] as const) {
        for (const option of select(name + "-" + field).options)
          option.disabled = names.some(
            other => other !== name && String(controls[other][field]) === option.value,
          );
      }
      select(name + "-key").value = key;
      select(name + "-gamepad").value = String(gamepad);
      return { button: actions[name], key, gamepad, run: run[name] };
    }),
    { foldCase: true },
  );
}
for (const name of names) {
  const row = document.createElement("div");
  row.className = "mapping";
  const title = actions[name].textContent;
  row.textContent = title;
  for (const field of ["key", "gamepad"] as const) {
    const label = document.createElement("label");
    label.textContent = field === "key" ? "Key" : "Pad";
    const box = document.createElement("select");
    box.id = name + "-" + field;
    box.setAttribute("aria-label", title + " " + field);
    const values =
      field === "key"
        ? [..."0123456789abcdefghijklmnopqrstuvwxyz", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]
        : Array.from({ length: 17 }, (_, i) => String(i));
    for (const value of values) box.add(new Option(value, value));
    label.append(box);
    row.append(label);
  }
  element("#bindings").append(row);
}
element("details").onchange = () => {
  if (!profile) return;
  const next = structuredClone(prefs);
  next.reducedMotion = reduce.checked;
  next.subtitles = captions.checked;
  next.subtitleScale = Number(select("scale").value);
  next.palette = select("palette").value as PlayerPreferences["palette"];
  for (const name of names) {
    const control = (next.controls as typeof defaults.controls)[name];
    control.key = select(name + "-key").value;
    control.gamepad = Number(select(name + "-gamepad").value);
    if (name === "one" || name === "two") control.touch = select("first").value === name ? "left" : "right";
  }
  commit(next);
  apply();
};
element("#reset").onclick = () => {
  if (profile) {
    commit(defaults, true);
    apply(true);
  }
};
