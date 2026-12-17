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
  const { follow, draw } = await createScene(canvas);
  const { read, clear } = trailControls(canvas, follow, true);
  const display = createDisplay();
  let snapshot: Snapshot<State> | undefined;
  function frame() {
    if (snapshot) draw(display.view(performance.now()) ?? snapshot.state, snapshot.slot, snapshot.connected);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  let jumpSeq = 0;
  const room = connect<State, Move>(
    next => {
      const now = performance.now();
      display.receive(next, now);
      snapshot = next;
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
      const action = read(jumpSeq);
      if (!action) return;
      const { command, press } = action;
      const sent = room.send(command);
      display.input(sent, command, now);
      if (sent && press) jumpSeq = sent;
    },
    reason => {
      display.reset();
      clear();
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
