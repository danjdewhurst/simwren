import { bindSound } from "../../src/client/audio.ts";
import { connect } from "../../src/client/connection.ts";
import { standWhilePaused, trailControls } from "../trail-controls.ts";
import type { Snapshot } from "../../src/game.ts";
import { createPredictor } from "../../src/predict.ts";
import { blend } from "./display.ts";
import { game, terrain, type State, type Move } from "./game.ts";
import { createScene } from "./scene.ts";
import { createSound } from "./sound.ts";

function required<T>(value: T | null) {
  if (!value) throw new Error("Missing Echo Valley interface");
  return value;
}
const status = required(document.querySelector("#status"));
// The seconds stay outside the status line, so a screen reader does not say each one.
const restart = required(document.querySelector("#restart"));
const canvas = required(document.querySelector("canvas"));
const audio = required(document.querySelector<HTMLButtonElement>("#audio"));
const roster = required(document.querySelector("#roster"));
const level = required(document.querySelector("#level"));
let play: ReturnType<typeof createSound> | undefined;
const sound = bindSound(audio, {
  onchange(output) {
    try {
      play = output ? createSound(output) : undefined;
      audio.textContent = output ? "Sound on" : "Sound off";
    } catch {
      // Close the context, so a forest without its other sounds does not keep playing.
      sound.off();
      audio.textContent = "Retry sound";
    }
  },
  onproblem() {
    audio.textContent = "Retry sound";
  },
});
// Smoothing only. The room decides where everything moves.
const still = matchMedia("(prefers-reduced-motion: reduce)");
const display = createPredictor<State, Move>({
  tickMs: game.tickMs,
  ...(still.matches ? {} : { blend }),
});
let latest: Snapshot<State> | undefined;
audio.disabled = true;

function objective(state: State, slot: number) {
  const player = state.players[slot];
  if (state.won) return "Both birds safe!";
  if (!state.open) return "Push the crate onto the gold plate";
  if (!player || player.z > 0) return "Gate open · Find the gold lift";
  if (player.z > -4) return "Ride the lift up and cross the ledge";
  return "Follow the call · Find the yellow bird";
}
async function start() {
  const { follow, draw } = await createScene(canvas);
  const { read, clear, turn } = trailControls(canvas, follow, false);
  function frame(now: number) {
    turn(now);
    const view = display.view(performance.now());
    if (view && latest) {
      const state = standWhilePaused(latest, view);
      const { slot, connected } = latest;
      draw(state, slot, connected);
      const player = state.players[slot];
      if (player) play?.(player, follow.yaw, state.players, state.animal);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  const room = connect<State, Move>(
    next => {
      if (!latest) audio.disabled = false;
      latest = next;
      display.receive(next, performance.now());
      const { state, slot, connected } = next;
      const hint = objective(state, slot);
      if (status.textContent !== hint) status.textContent = hint;
      restart.textContent = state.won ? ` Restart in ${Math.ceil(state.resetIn / 20)}s` : "";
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
      latest = undefined;
      display.reset();
      sound.off();
      audio.disabled = true;
      audio.textContent = "Sound off";
      restart.textContent = "";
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
