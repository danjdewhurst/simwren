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
    const view = createViewport(canvas);
    const { move } = controls(() => true);
    let level: Level | undefined;
    let pending: State | undefined;
    let closed = false;
    let frame = 0;
    const room = connect<State, Move>(
      async ({ state, slot }) => {
        if (closed) return;
        if (!level) {
          const loading = !!pending;
          pending = state;
          if (loading) return;
          const response = await fetch("/level.json", { cache: "no-store" });
          if (!response.ok) throw new Error("Missing level");
          const map: Level = await response.json();
          if (closed) return;
          title.textContent = document.title = map.name;
          view.show(map);
          await view.ready();
          if (closed) return;
          level = map;
          status.textContent = score(map, pending, slot);
          view.play(pending);
          pending = undefined;
          return;
        }
        const command = move();
        if (!state.joined[slot] || command.x || command.z) room.send(command);
        if (!pending)
          frame = requestAnimationFrame(() => {
            if (!level || !pending || closed) return;
            status.textContent = score(level, pending, slot);
            view.play(pending);
            pending = undefined;
          });
        pending = state;
      },
      reason => {
        closed = true;
        cancelAnimationFrame(frame);
        status.textContent = reason === "full" ? "Room full" : "Disconnected. Reload to join.";
      },
    );
  } catch {
    status.textContent = "Cannot load game. Check WebGL 2 and reload.";
  }
}
