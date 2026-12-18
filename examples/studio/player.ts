import { connect } from "../../src/client/connection.ts";
import type { Level } from "../../src/level3d.ts";
import { controls, networkInput, score } from "./controls.ts";
import type { Project } from "../../src/project3d.ts";
import type { Command, State } from "./game.ts";
import { createViewport } from "./viewport.ts";

const status = document.querySelector("#score");
const canvas = document.querySelector("canvas");
const title = document.querySelector("strong");
if (status && canvas && title) {
  try {
    const view = createViewport(canvas);
    const { command, checkpoint, resetInput } = controls(() => true);
    let level: Level | undefined;
    let source: Level | Project | undefined;
    window.addEventListener("focusin", event => {
      if (event.composedPath().some(node => node instanceof HTMLDialogElement)) resetInput();
    });
    let current: string | undefined;
    function show(state: State) {
      if (!source) throw new Error("Missing level");
      const id = state.checkpoint?.level;
      if (!level || current !== id) {
        current = id;
        const scene = "levels" in source ? source.levels.find(l => l.id === id) : undefined;
        if ("levels" in source) {
          if (!scene) throw new Error("Missing checkpoint level");
          level = { ...scene, version: 1, assets: source.assets };
        } else level = source;
        if (title) title.textContent = document.title = level.name;
        if (title) title.hidden = !!state.checkpoint;
        view.show(level, undefined, scene?.exits);
        if (view.hasParticles()) view.play(state);
        checkpoint(!!state.checkpoint);
      }
      return level;
    }
    let pending: State | undefined;
    let loading = false;
    let closed = false;
    let frame = 0;
    let generation = 0;
    let epoch: unknown;
    let sendInput = networkInput(command);
    const room = connect<State, Command>(
      async snapshot => {
        const { state, slot, ack } = snapshot;
        // Private seats reset their command sequence after a reconnect.
        if ("epoch" in snapshot && epoch !== snapshot.epoch) {
          epoch = snapshot.epoch;
          sendInput = networkInput(command);
          resetInput();
        }
        closed = false;
        if (loading || !level || current !== state.checkpoint?.level) {
          pending = state;
          if (loading) return;
          loading = true;
          const started = generation;
          cancelAnimationFrame(frame);
          try {
            if (!source) {
              let data: Level | Project;
              try {
                const response = await fetch("/level.json", {
                  cache: "no-store",
                  signal: AbortSignal.timeout(5000),
                });
                if (!response.ok) throw new Error("Missing level");
                data = await response.json();
              } catch (error) {
                if (
                  !(
                    error instanceof TypeError ||
                    (error instanceof DOMException && error.name === "TimeoutError")
                  )
                )
                  throw error;
                // A dropped connection can interrupt the first fetch. Keep the seat
                // and let the next snapshot retry after a short backoff.
                status.textContent = "Connection interrupted. Retrying level…";
                await new Promise(resolve => setTimeout(resolve, 500));
                return;
              }
              if (closed || generation !== started) return;
              source = data;
            }
            do {
              show(pending);
              await view.ready();
              if (closed || generation !== started) return;
            } while (current !== pending.checkpoint?.level);
          } finally {
            if (generation === started) loading = false;
          }
          status.textContent = score(show(pending), pending, slot);
          view.play(pending);
          pending = undefined;
          return;
        }
        sendInput(room.send, !!state.joined[slot], ack);
        if (view.hasParticles()) {
          status.textContent = score(level, state, slot);
          view.play(state);
          return;
        }
        if (!pending)
          frame = requestAnimationFrame(() => {
            if (!level || !pending || closed) return;
            status.textContent = score(show(pending), pending, slot);
            view.play(pending);
            pending = undefined;
          });
        pending = state;
      },
      reason => {
        closed = true;
        view.stopEffects();
        level = undefined;
        source = undefined;
        generation++;
        epoch = undefined;
        pending = undefined;
        loading = false;
        cancelAnimationFrame(frame);
        status.textContent = reason === "full" ? "Room full" : "Disconnected. Reload to join.";
      },
    );
  } catch {
    status.textContent = "Cannot load game. Check WebGL 2 and reload.";
  }
}
