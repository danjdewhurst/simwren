import { timeline } from "./timeline.ts";
import { connect } from "../../src/client/connection.ts";
import type { Level } from "../../src/level3d.ts";
import { controls, networkInput, score } from "./controls.ts";
import type { Project } from "../../src/project3d.ts";
import type { PlayerCommand as Command } from "./player-game.ts";
import type { PlayerState as State } from "./panels.ts";
import { playerUI } from "./player-ui.ts";
import { createViewport } from "./viewport.ts";

const status = document.querySelector("#score");
const canvas = document.querySelector("canvas");
const title = document.querySelector("strong");
if (status && canvas && title) {
  try {
    const view = createViewport(canvas);
    const profile = timeline(view, true);
    const pause = document.querySelector<HTMLButtonElement>("#pause");
    const menu = document.querySelector<HTMLDialogElement>("#break");
    const resume = document.querySelector<HTMLButtonElement>("#resume");
    const notice = document.querySelector("#notice");
    if (!pause || !menu || !resume || !notice) throw new Error("Missing pause controls");
    const active = () => !document.hidden && !menu.open;
    const { command, checkpoint, resetInput, select } = controls(active);
    function suspend() {
      resetInput();
      if (!menu?.open) menu?.showModal();
    }
    pause.onclick = suspend;
    // Reset before the dialog closes. The close event comes late and would drop a key pressed right after it.
    resume.onclick = () => {
      resetInput();
      menu.close();
    };
    menu.oncancel = resetInput;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) suspend();
    });
    const ui = document.getElementById("playerUI");
    if (!ui) throw new Error("Missing player interface");
    const drawUI = playerUI(ui, select);
    let level: Level | undefined;
    let source: Level | Project | undefined;
    window.addEventListener("focusin", event => {
      if (event.composedPath().some(node => node instanceof ShadowRoot || node instanceof HTMLDialogElement))
        resetInput();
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
        checkpoint(!!level.quest || !!state.checkpoint || !!state.environment);
      }
      drawUI(id ?? "level-1", level.panels, state);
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
        profile?.snapshot(snapshot.tick, state);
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
              const data = await loadLevel();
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
        if (active()) sendInput(room.send, !!state.joined[slot], ack);
        if (view.hasParticles()) {
          status.textContent = score(show(state), state, slot);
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
        profile?.end();
        closed = true;
        ui.replaceChildren();
        view.stopEffects();
        level = undefined;
        source = undefined;
        generation++;
        epoch = undefined;
        pending = undefined;
        loading = false;
        cancelAnimationFrame(frame);
        status.textContent = reason === "full" ? "Room full" : "Disconnected";
        if ("leave" in room) {
          menu.close();
          return;
        }
        notice.textContent = status.textContent + ". Rejoin an available seat or try again later.";
        resume.textContent = "Rejoin";
        resume.onclick = () => location.reload();
        suspend();
      },
      profile?.traffic,
    );
  } catch {
    status.textContent = "Cannot load game. Check WebGL 2 and reload.";
  }
}

// Keep the initial draw pending until the level arrives. Only idle time counts
// against the deadline so a large export can load over a slow connection.
async function loadLevel(): Promise<Level | Project> {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timer = setTimeout(abort, 10000);
    try {
      const response = await fetch("/level.json", { cache: "no-store", signal: controller.signal });
      if (!response.ok || !response.body) throw new Error("Missing level");
      const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, stream) {
            clearTimeout(timer);
            timer = setTimeout(abort, 10000);
            stream.enqueue(chunk);
          },
        }),
      );
      return await new Response(body).json();
    } catch (error) {
      if (attempt >= 2 || !(error instanceof TypeError || controller.signal.aborted)) throw error;
      if (status) status.textContent = "Connection interrupted. Retrying level…";
    } finally {
      clearTimeout(timer);
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}
