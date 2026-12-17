import { connect } from "../../src/client/connection.ts";
import { trailControls } from "../trail-controls.ts";
import type { Snapshot } from "../../src/game.ts";
import { terrain, type State, type Move } from "./game.ts";
import { createScene } from "./scene.ts";
import { createSound } from "./sound.ts";

function required<T>(value: T | null) {
  if (!value) throw new Error("Missing Echo Valley interface");
  return value;
}
const status = required(document.querySelector("#status"));
const canvas = required(document.querySelector("canvas"));
const audio = required(document.querySelector<HTMLButtonElement>("#audio"));
const roster = required(document.querySelector("#roster"));
const level = required(document.querySelector("#level"));
const sound = createSound();
function mute() {
  sound.disable();
  audio.setAttribute("aria-pressed", "false");
  audio.textContent = "Sound off";
}
audio.onclick = async () => {
  if (audio.getAttribute("aria-pressed") === "true") {
    mute();
    return;
  }
  audio.disabled = true;
  try {
    await sound.enable();
    audio.setAttribute("aria-pressed", "true");
    audio.textContent = "Sound on";
  } catch {
    mute();
    audio.textContent = "Retry sound";
  } finally {
    audio.disabled = false;
  }
};
window.addEventListener("pagehide", mute);

function objective(state: State, slot: number) {
  const player = state.players[slot];
  if (state.won) return "Both birds safe! Restart in " + Math.ceil(state.resetIn / 20) + "s";
  if (!state.open) return "Push the crate onto the gold plate";
  if (!player || player.z > 0) return "Gate open · Find the gold lift";
  if (player.z > -4) return "Ride the lift up and cross the ledge";
  return "Follow the call · Find the yellow bird";
}
async function start() {
  const { follow, draw } = await createScene(canvas);
  const { read, clear } = trailControls(canvas, follow, false);
  let latest: Snapshot<State> | undefined;
  function frame() {
    if (latest) {
      const { state, slot, connected } = latest;
      draw(state, slot, connected);
      const player = state.players[slot];
      if (player) sound.update(player, follow.yaw, state.players, state.animal);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  const room = connect<State, Move>(
    next => {
      latest = next;
      const { state, slot, connected } = next;
      const hint = objective(state, slot);
      if (status.textContent !== hint) status.textContent = hint;
      const mode = connected.every(Boolean) ? "Duo" : "Solo";
      if (roster.textContent !== mode) roster.textContent = mode;
      const name = state.level + 1 + "/2 · " + terrain[state.level].id;
      if (level.textContent !== name) level.textContent = name;
      const action = read();
      if (action && !state.won) {
        const { x, z, sprint } = action.command;
        room.send({ x, z, sprint });
      }
    },
    reason => {
      clear();
      mute();
      latest = undefined;
      status.textContent =
        reason === "full" ? "Both places are taken." : "Disconnected. Reload to join again.";
    },
  );
}
if (canvas.getContext("webgl2", { antialias: true }))
  start().catch(error => {
    console.error(error);
    status.textContent = "Could not load the valley. Reload to try again.";
  });
else status.textContent = "Echo Valley requires WebGL 2.";
