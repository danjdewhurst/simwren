import { connect } from "../../src/client/connection.ts";
import { trailControls } from "../trail-controls.ts";
import type { Snapshot } from "../../src/game.ts";
import { gems, type Move, type State } from "./game.ts";
import { createDisplay } from "./prediction.ts";
import { createScene } from "./scene.ts";

function required<T>(node: T | null) {
  if (!node) throw new Error("Missing Wildwood interface");
  return node;
}
const status = required(document.querySelector("#status"));
const canvas = required(document.querySelector("canvas"));
const score = required(document.querySelector("#score"));
required(document.querySelector("#total")).textContent = String(gems.length);

async function start() {
  const { director, draw } = await createScene(canvas);
  const tour = required(document.querySelector<HTMLButtonElement>("#tour"));
  const view = required(document.querySelector<HTMLButtonElement>("#view"));
  let mode: "Follow" | "Fixed" | "Orbit" = "Follow";
  let angle = 0;
  const { follow } = director;
  const { read, clear } = trailControls(
    canvas,
    {
      get yaw() {
        return mode === "Follow" ? follow.yaw : angle;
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
    else
      director.select({
        mode: "orbit",
        center: { x: 0, y: 1, z: -10 },
        radius: 37,
        pitch: 1,
        yaw: 0,
        radiansPerSecond: 0.18,
        fov: 64,
      });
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
  function frame() {
    const playing = director.playing;
    if (snapshot)
      angle = draw(display.view(performance.now()) ?? snapshot.state, snapshot.slot, snapshot.connected);
    if (playing && !director.playing) finish();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  let jumpSeq = 0;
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
        ? "All gems found! New trail in " + Math.ceil(state.resetIn / 25) + "s"
        : state.collected.slice(0, 4).every(Boolean)
          ? "Jump the gap for the last gem"
          : connected.every(Boolean)
            ? "Collect the gems together"
            : "Find all five gems · Solo";
      if (status.textContent !== message) status.textContent = message;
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
      display.reset();
      finish();
      tour.disabled = view.disabled = true;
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
