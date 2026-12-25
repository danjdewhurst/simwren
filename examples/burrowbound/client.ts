import { bindSound } from "../../src/client/audio.ts";
import { connect } from "../../src/client/connection.ts";
import { bindControls, type Control } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { tileGlide } from "../glide.ts";
import { walkControl, walkInput } from "../walk.ts";
import { paint, paintMasonry } from "./art.ts";
import { game, limit, moves, tether, type Input, type State } from "./game.ts";

function required<T>(value: T | null): T {
  if (!value) throw Error("Missing game interface");
  return value;
}
const element = (id: string) => required(document.getElementById(id));
const canvas = required(document.querySelector("canvas"));
const ctx = required(canvas.getContext("2d"));
const guide = required(document.querySelector("dialog"));
// Every press counts, so the line of presses has no limit. Act waits in it too.
const walk = walkInput<"act">(250, Infinity);
element("help").onclick = () => {
  walk.clear();
  guide.showModal();
};
guide.onclose = () => canvas.focus();
const button = element("sound") as HTMLButtonElement;
button.addEventListener("click", () => canvas.focus());
const sound = bindSound(button, {
  onchange(output) {
    button.textContent = output ? "Sound on" : "Sound off";
    if (output) chime(523);
  },
  onproblem() {
    button.textContent = "Retry sound";
  },
});
function chime(note: number) {
  sound.tone({ from: note, seconds: 1.3, volume: 0.085 });
}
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
const restart = element("restart") as HTMLButtonElement;
const actions = new Map(
  [...document.querySelectorAll<HTMLButtonElement>("[data-action]")].map(button => [
    button.dataset.action,
    button,
  ]),
);
function hint(s: State, slot: number) {
  if (s.outcome)
    return (
      (s.outcome === "won" ? "You escaped!" : "Expedition lost.") + " Choose New expedition to play again."
    );
  const [a, b] = s.players;
  if (!a || !b) return "";
  if (!s.players[slot]?.hp) return "You are down. Your friend can revive you with Act.";
  if (!a.hp || !b.hp)
    return `${a.hp ? "Hare" : "Fox"} is down. Move ${s.rank > 0 ? "within two steps" : "beside them"} and use Act.`;
  if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) >= tether)
    return "Lantern at its limit! Move closer together.";
  return s.open
    ? "Gate open! Meet at the arch on the right."
    : "Stand on both blue diamonds together to open the gate.";
}

// The last press. The room keeps one command per tick, so the next one waits for its answer.
let sent = 0;
let acked = 0;
let epoch: unknown;
/** Send the oldest press, or return false if none waits or is on its way. */
function step() {
  if (acked < sent) return true;
  const input = walk.pressed();
  if (input) sent = room.send(input) || 0;
  return input !== undefined;
}
/** Send one step per snapshot while a direction stays down. The latest direction wins, also at a wall. */
function keepWalking(s: State, slot: number) {
  const direction = walk.repeat(performance.now(), () => true);
  const player = s.players[slot];
  if (!direction || !player) return;
  const x = player.x + moves[direction].x;
  const y = player.y + moves[direction].y;
  // Each step into a bat costs a heart, so that takes a new press.
  if (!s.enemies.some(enemy => enemy.x === x && enemy.y === y)) room.send(direction);
}

/** Turn all game controls off after a disconnect, or only the actions while this player is down. */
function lock(off: boolean, down = false) {
  for (const button of [restart, ...actions.values()]) {
    const disabled = off || (down && button !== restart);
    if (button.disabled === disabled) continue;
    button.disabled = disabled;
    if (disabled) button.setAttribute("aria-describedby", goal.id);
    else button.removeAttribute("aria-describedby");
  }
}

// Each animation frame moves the players toward their tiles and redraws. Reduced motion shows the latest tiles. The
// loop stops after a disconnect or a draw failure.
const still = matchMedia("(prefers-reduced-motion: reduce)");
const walkers = tileGlide(game.tickMs);
const masonry = document.createElement("canvas");
masonry.width = canvas.width;
masonry.height = canvas.height;
const stone = required(masonry.getContext("2d"));
let built = "";
let shown: State | undefined;
let walking = false;
let latest: Snapshot<State> | undefined;
let running = false;
let failed = false;
let drawing = 0;
let previous: number | undefined;
function frame(now: number) {
  const elapsed = now - (previous ?? now);
  previous = now;
  if (latest) {
    try {
      const { state: s, slot } = latest;
      const fresh = shown !== s;
      if (fresh) {
        const layout = JSON.stringify([s.floor, s.walls]);
        if (built !== layout) paintMasonry(stone, s);
        built = layout;
        shown = s;
      }
      if (still.matches) walkers.clear();
      const players = s.players.map((player, i) => walkers.move(i, player, elapsed));
      // Between two snapshots the picture changes only while a player is on the way.
      if (fresh || walking) paint(ctx, masonry, s, slot, Math.floor(s.tick / 3) % 2, players);
      walking = players.some(({ x, y }, i) => x !== s.players[i]?.x || y !== s.players[i]?.y);
    } catch (error) {
      running = false;
      failed = true;
      goal.textContent = "Cannot draw the game. Reload to try again.";
      console.error(error);
      return;
    }
  }
  drawing = requestAnimationFrame(frame);
}

const room = connect<State, Input>(
  snapshot => {
    const { state: s, slot, connected, ack = 0 } = snapshot;
    const ready = connected.every(Boolean);
    music(s);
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
    restart.hidden = !ready || !s.outcome;
    const message = ready ? hint(s, slot) : "Open this page in a second tab to join the expedition.";
    // Later snapshots must not hide why the picture stopped.
    if (!failed && goal.textContent !== message) goal.textContent = message;

    // A new floor, a new expedition, a fall or a missing partner ends the walk.
    if (!ready || s.outcome || !s.players[slot]?.hp || s.floor !== last?.floor || s.tick < last.tick)
      walk.clear();
    last = s;
    acked = ack;
    // After a private room pauses, the old connection never answers.
    const current = "epoch" in snapshot && snapshot.epoch;
    if (epoch !== current) sent = 0;
    epoch = current;
    const down = ready && !s.outcome && !s.players[slot]?.hp;
    if (down && !action("act").disabled) fall();
    lock(false, down);
    walkers.receive(`${epoch} ${s.floor}`, s.tick);
    latest = snapshot;
    if (!running && !failed) {
      running = true;
      drawing = requestAnimationFrame(frame);
    }
    if (!step()) keepWalking(s, slot);
  },
  reason => {
    epoch = undefined;
    running = false;
    cancelAnimationFrame(drawing);
    walkers.clear();
    walk.clear();
    lock(true);
    goal.textContent = reason === "full" ? "Both seats are taken." : "Connection lost. Reload to rejoin.";
  },
);
restart.onclick = () => room.send("restart");
function action(name: string) {
  const button = actions.get(name);
  if (!button) throw Error("Missing game control");
  return button;
}
// A held Enter clicks a focused button many times a tick. Each click would wait in line and move the player later.
for (const button of actions.values())
  button.addEventListener("keydown", event => {
    if (event.repeat && event.key === "Enter") event.preventDefault();
  });
const direction = (name: keyof typeof moves, codes: string[]) => ({
  ...walkControl(action(name), name, walk, step),
  codes,
});
// The controls end each hold here. Drop the presses that wait too.
addEventListener("blur", walk.clear);
addEventListener("pagehide", walk.clear);
document.addEventListener("visibilitychange", walk.clear);
// A press from before the revival must not act when it ends on the button. A click without a pointer still acts.
let stale = false;
action("act").addEventListener("pointerdown", () => {
  stale = action("act").disabled;
});
action("act").addEventListener("click", event => {
  if (stale && event.detail > 0) event.stopImmediatePropagation();
});
const controls: Control[] = [
  direction("up", ["ArrowUp", "KeyW"]),
  direction("down", ["ArrowDown", "KeyS"]),
  direction("left", ["ArrowLeft", "KeyA"]),
  direction("right", ["ArrowRight", "KeyD"]),
  {
    button: action("act"),
    codes: ["Space"],
    run() {
      walk.tap("act");
      step();
    },
  },
];
let unbind = bindControls(controls);
/** Forget each hold from before the fall, so any new press works after the revival. */
function fall() {
  stale = true;
  unbind();
  unbind = bindControls(controls);
}
// The keys of a fallen player do nothing. Without this, they would scroll the page.
addEventListener("keydown", event => {
  const down = action("act").disabled && !restart.disabled;
  const free = event.target === canvas || event.target === document.body;
  const modified = event.altKey || event.ctrlKey || event.metaKey;
  // Space still presses a focused button.
  const scrolls = event.code.startsWith("Arrow") || (event.code === "Space" && free);
  if (down && scrolls && !modified && !guide.open) event.preventDefault();
});
// After a game key, Space must act and not press the button that had focus.
addEventListener("keydown", event => {
  if (event.defaultPrevented && !event.repeat) canvas.focus({ preventScroll: true });
});
