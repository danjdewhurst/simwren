import { connect } from "../../src/client/connection.ts";
import { paint } from "./art.ts";
import { game, limit, tether, type Input, type State } from "./game.ts";

function required<T>(value: T | null): T {
  if (!value) throw Error("Missing game interface");
  return value;
}
const element = (id: string) => required(document.getElementById(id));
const canvas = required(document.querySelector("canvas"));
const ctx = required(canvas.getContext("2d"));
const guide = required(document.querySelector("dialog"));
element("help").onclick = () => {
  held = null;
  guide.showModal();
};
guide.onclose = () => canvas.focus();
let audio: AudioContext | undefined;
function chime(note: number) {
  if (audio?.state !== "running") return;
  const t = audio.currentTime;
  const bell = audio.createOscillator(),
    gain = audio.createGain();
  bell.frequency.value = note;
  gain.gain.setValueAtTime(0.085, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
  bell.connect(gain).connect(audio.destination);
  bell.start();
  bell.stop(t + 1.4);
}
const sound = element("sound");
sound.onclick = async () => {
  canvas.focus();
  audio ??= new AudioContext();
  if (sound.getAttribute("aria-pressed") === "true") {
    await audio.suspend();
    sound.textContent = "Sound off";
    sound.setAttribute("aria-pressed", "false");
  } else {
    await audio.resume();
    sound.textContent = "Sound on";
    sound.setAttribute("aria-pressed", "true");
    chime(523);
  }
};
let last: State | undefined;
function music(s: State) {
  if (!last || s.tick === last.tick) return;
  if (s.outcome !== last.outcome) chime(s.outcome === "lost" ? 98 : 784);
  else if (s.floor !== last.floor || s.open !== last.open) chime(659);
  else if (s.gold > last.gold) chime(988);
  else if (s.players.some((p, i) => p.hp !== last?.players[i]?.hp) || s.enemies.length < last.enemies.length)
    chime(147);
  else if (s.tick % 16 === 0) chime([196, 294, 392, 330, 247, 294, 220, 262][(s.tick / 16) % 8] ?? 262);
}
const goal = element("goal");
function hint(s: State) {
  if (s.outcome)
    return (
      (s.outcome === "won" ? "You escaped!" : "Expedition lost.") + " Press Space or Act for a new dungeon."
    );
  const [a, b] = s.players;
  if (!a || !b) return "";
  if (!a.hp || !b.hp) return "Move beside your friend and use Act to revive.";
  if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) >= tether)
    return "Lantern at its limit! Move closer together.";
  return s.open
    ? "Gate open! Meet at the arch on the right."
    : "Stand on both blue diamonds together to open the gate.";
}
let held: Input | null = null;
const room = connect<State, Input>(
  ({ state: s, slot, connected }) => {
    const ready = connected.every(Boolean);
    music(s);
    paint(ctx, s, slot, Math.floor(s.tick / 3) % 2);
    s.players.forEach((p, i) => {
      const id = i ? "hare" : "fox";
      element(id).textContent =
        (i ? "Hare" : "Fox") +
        (slot === i ? " (you) " : " ") +
        (connected[i] ? "♥".repeat(p.hp) || "Down" : "Away");
    });
    element("floor").textContent = "Floor " + s.floor + "/5";
    element("loot").textContent = "♦ " + s.gold + " gold";
    const seconds = Math.ceil(((limit - s.tick) * game.tickMs) / 1000);
    element("time").textContent = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    const message = ready ? hint(s) : "Open this page in a second tab to join the expedition.";
    if (goal.textContent !== message) goal.textContent = message;
    if (held && ready && !s.outcome && last?.tick !== s.tick) room.send(held);
    last = s;
  },
  reason => {
    goal.textContent = reason === "full" ? "Both seats are taken." : "Connection lost. Reload to rejoin.";
  },
);
function press(input: Input) {
  held = input === "act" ? null : input;
  room.send(input);
}
const keys = new Map<string, Input>([
  ["ArrowLeft", "left"],
  ["ArrowRight", "right"],
  ["ArrowUp", "up"],
  ["ArrowDown", "down"],
  ["KeyW", "up"],
  ["KeyA", "left"],
  ["KeyS", "down"],
  ["KeyD", "right"],
  ["Space", "act"],
]);
window.addEventListener("keydown", e => {
  const input = keys.get(e.code);
  if (!input || guide.open || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === "Space" && e.target instanceof HTMLButtonElement) return;
  e.preventDefault();
  if (!e.repeat) {
    canvas.focus({ preventScroll: true });
    press(input);
  }
});
window.addEventListener("keyup", e => {
  if (keys.get(e.code) === held) held = null;
});
window.addEventListener("blur", () => {
  held = null;
});
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-action]")) {
  button.onpointerdown = e => {
    button.setPointerCapture(e.pointerId);
    press(button.dataset.action as Input);
  };
  button.onlostpointercapture = () => {
    held = null;
  };
  button.onclick = e => {
    if (e.detail === 0) room.send(button.dataset.action as Input);
  };
}
