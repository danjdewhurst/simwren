import { connect } from "../../src/client/connection.ts";
import type { Level } from "../../src/level3d.ts";
import { controls, score } from "./controls.ts";
import type { Move, State } from "./game.ts";
import { createViewport } from "./viewport.ts";

const status = document.querySelector("#score");
const canvas = document.querySelector("canvas");
const title = document.querySelector("strong");
if (status && canvas && title) {
  try {
    const response = await fetch("/level.json");
    if (!response.ok) throw new Error("Missing level");
    const level: Level = await response.json();
    title.textContent = document.title = level.name;
    const view = createViewport(canvas);
    let ready = false;
    const { move } = controls(() => true);
    let frame = 0;
    const room = connect<State, Move>(
      ({ state, slot }) => {
        const command = move();
        if (!state.joined[slot] || command.x || command.z) room.send(command);
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (!ready) {
            view.show(level);
            ready = true;
          }
          status.textContent = score(level, state, slot);
          view.play(state);
        });
      },
      reason => {
        cancelAnimationFrame(frame);
        status.textContent = reason === "full" ? "Room full" : "Disconnected. Reload to join.";
      },
    );
  } catch {
    status.textContent = "Cannot load game. Check WebGL 2 and reload.";
  }
}
