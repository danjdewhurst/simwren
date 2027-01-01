import { connect } from "../../src/client/connection.ts";
import { standWhilePaused, trailControls } from "../trail-controls.ts";
import type { Snapshot } from "../../src/game.ts";
import { gems, type Move, type State } from "./game.ts";
import { createDisplay } from "./prediction.ts";
import { createScene, orbitRig } from "./scene.ts";

function required<T>(node: T | null) {
  if (!node) throw new Error("Missing Wildwood interface");
  return node;
}
const status = required(document.querySelector("#status"));
// The seconds stay outside the status line, so a screen reader does not say each one.
const restart = required(document.querySelector("#restart"));
const canvas = required(document.querySelector("canvas"));
const score = required(document.querySelector("#score"));
required(document.querySelector("#total")).textContent = String(gems.length);

async function start() {
  const { director, draw, yaw } = await createScene(canvas);
  const tour = required(document.querySelector<HTMLButtonElement>("#tour"));
  const view = required(document.querySelector<HTMLButtonElement>("#view"));
  let mode: "Follow" | "Fixed" | "Orbit" = "Follow";
  const { follow } = director;
  const { read, clear, resume, turn } = trailControls(
    canvas,
    {
      get yaw() {
        return mode === "Follow" ? follow.yaw : yaw();
      },
      orbit(x, y) {
        if (!director.playing && mode === "Follow") follow.orbit(x, y);
      },
      zoom(delta) {
        if (!director.playing && mode === "Follow") follow.zoom(delta);
      },
    },
    true,
  );
  view.onclick = () => {
    mode = mode === "Follow" ? "Fixed" : mode === "Fixed" ? "Orbit" : "Follow";
    view.textContent = mode;
    if (mode === "Follow") director.select({ mode: "follow" });
    else if (mode === "Fixed")
      director.select({
        mode: "fixed",
        pose: { position: { x: 0, y: 29, z: 11 }, pitch: 0.94, yaw: 0, fov: 62 },
      });
    else director.select(orbitRig);
    view.blur();
  };
  function finish() {
    director.stop();
    clear();
    view.disabled = false;
    tour.textContent = "Tour";
  }
  tour.onclick = () => {
    tour.blur();
    if (director.playing) return finish();
    clear();
    director.play([
      { seconds: 0, position: { x: 0, y: 6, z: 10 }, yaw: 0, pitch: 0.55, fov: 62 },
      { seconds: 4, position: { x: 0, y: 4, z: -3 }, yaw: 0, pitch: 0.3, fov: 48, transition: "smooth" },
      { seconds: 4.5, position: { x: 7, y: 11, z: -12 }, yaw: 0.55, pitch: 0.58, fov: 58, transition: "cut" },
      { seconds: 9, position: { x: 0, y: 6, z: -18 }, yaw: 0, pitch: 0.46, fov: 45, transition: "smooth" },
    ]);
    view.disabled = true;
    tour.textContent = "Skip";
  };
  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && director.playing) finish();
  });
  const display = createDisplay();
  let snapshot: Snapshot<State> | undefined;
  function frame(now: number) {
    turn(now);
    const playing = director.playing;
    if (snapshot)
      draw(
        standWhilePaused(snapshot, display.view(performance.now()) ?? snapshot.state),
        snapshot.slot,
        snapshot.connected,
        mode === "Orbit",
      );
    if (playing && !director.playing) finish();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  let jumpSeq = 0;
  let epoch: unknown;
  const room = connect<State, Move>(
    next => {
      const now = performance.now();
      display.receive(next, now);
      snapshot = next;
      tour.disabled = false;
      view.disabled = director.playing;
      const { state, connected, ack, tick } = next;
      const count = state.collected.filter(Boolean).length;
      if (score.textContent !== String(count)) score.textContent = String(count);
      const message = state.won
        ? "All gems found!"
        : state.collected.slice(0, 4).every(Boolean)
          ? "Jump the gap for the last gem"
          : connected.every(Boolean)
            ? "Collect the gems together"
            : "Find all five gems · Solo";
      if (status.textContent !== message) status.textContent = message;
      restart.textContent = state.won ? ` New trail in ${Math.ceil(state.resetIn / 25)}s` : "";
      const current = "epoch" in next && next.epoch;
      if (epoch !== current) {
        // After a private room pauses, the old connection never answers. A reloaded page also needs the last jump ID.
        jumpSeq = 0;
        resume(state.players[next.slot]?.lastJump ?? 0);
      }
      epoch = current;
      if (!tick || jumpSeq <= (ack ?? 0)) jumpSeq = 0;
      if (director.playing) return;
      const action = read(jumpSeq);
      if (!action) return;
      const { command, press } = action;
      const sent = room.send(command);
      display.input(sent, command, now);
      if (sent && press) jumpSeq = sent;
    },
    reason => {
      epoch = undefined;
      display.reset();
      finish();
      tour.disabled = view.disabled = true;
      restart.textContent = "";
      status.textContent =
        reason === "full" ? "Both places are taken." : "Disconnected. Reload to join again.";
    },
  );
}
if (canvas.getContext("webgl2", { antialias: true }))
  start().catch(error => {
    console.error(error);
    status.textContent = "Could not load the forest. Reload to try again.";
  });
else status.textContent = "Wildwood requires WebGL 2.";
