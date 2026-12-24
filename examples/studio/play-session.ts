import { timeline } from "./timeline.ts";
import { connect } from "../../src/client/connection.ts";
import { controls, networkInput, score } from "./controls.ts";
import { playerGame, type PlayerCommand as Command } from "./player-game.ts";
import type { PlayerState as State } from "./panels.ts";
import { playerUI } from "./player-ui.ts";
import { projectLevel } from "../../src/project3d.ts";
import type { Level } from "../../src/level3d.ts";
import type { editorViewport } from "./editor.ts";
import { el, notice, fail } from "./editor-ui.ts";
import { readHosted } from "./editor-session.ts";
import { inspector } from "./rules.ts";
import type { Workspace } from "./workspace.ts";

/** Own the solo timer or room connection until the player returns to the editor. */
export function bindPlaytest(
  canvas: HTMLCanvasElement,
  viewport: ReturnType<typeof editorViewport>,
  session: { readonly level: Level; readonly workspace: Workspace },
  cancelRoutes: () => void,
  refresh: () => void,
) {
  let stop: (() => void) | undefined;
  const canvasStyle = canvas.style;
  const { command, checkpoint, resetInput, select: choose } = controls(() => !!stop);
  function play(network: boolean) {
    if (stop) return;
    // A stick that the author already holds must return to its centre first.
    resetInput();
    cancelRoutes();
    const profile = timeline(viewport, network);
    const drawUI = playerUI(el("playerUI"), choose);
    const { workspace, level } = session;
    let map = level;
    let project = { ...workspace.project, start: workspace.active };
    let current = project.start;
    let live: ReturnType<typeof inspector> | undefined;
    checkpoint(false);
    function showMap(id: string) {
      current = id;
      map = projectLevel(project, id);
      viewport.show(map, undefined, project.levels.find(l => l.id === id)?.exits);
      el("inspector").hidden = true;
      live = !network && map.rules ? inspector(el("inspector"), map.rules) : undefined;
    }
    viewport.fit();
    if (network) canvasStyle.visibility = "hidden";
    else showMap(current);
    document.body.classList.add("playing");
    el("pad").hidden = el("playbar").hidden = false;
    el("mode").textContent = network ? "Hosted match" : "Playtest";
    el("score").textContent = "Connecting…";
    notice("WASD or arrows to move · Esc to exit");
    let close = () => {};
    const exit = () => {
      profile?.close();
      el("inspector").hidden = true;
      el("playerUI").replaceChildren();
      stop = undefined;
      close();
      resetInput();
      canvasStyle.visibility = "";
      viewport.play();
      document.body.classList.remove("playing");
      el("pad").hidden = el("playbar").hidden = true;
      refresh();
      notice("Back in the editor");
    };
    stop = exit;
    let queued: State | undefined;
    function render(state: State, slot?: number) {
      // The particle loop already owns the next draw. Stage its pose before that callback.
      if (viewport.hasParticles()) {
        queued = undefined;
        drawFrame(state, slot);
        return;
      }
      // Keep input and acknowledgements at room cadence, but draw only the latest pose.
      if (!queued)
        requestAnimationFrame(() => {
          if (stop !== exit || !queued) return;
          drawFrame(queued, slot);
          queued = undefined;
        });
      queued = state;
    }
    function drawFrame(state: State, slot?: number) {
      if (state.checkpoint && current !== state.checkpoint.level) showMap(state.checkpoint.level);
      checkpoint(!!map.quest || !!state.checkpoint || !!state.environment);
      el("score").textContent = score(map, state, slot);
      drawUI(current, map.panels, state);
      const d = state.npc?.decision;
      if (d)
        el("score").textContent +=
          " · NPC branch " +
          d.branch +
          " · " +
          d.action +
          " · Target " +
          (d.target === null ? "none" : "P" + (d.target + 1)) +
          " · Checks " +
          d.checked +
          " · Scores " +
          d.relationships.join(" / ");
      viewport.play(state);
    }
    if (network) {
      let pending: State | undefined;
      let ready = false;
      const sendInput = networkInput(command);
      const room = connect<State, Command>(
        ({ state, slot, ack, tick }) => {
          profile?.snapshot(tick, state);
          if (stop !== exit) return;
          // Fetch after the first snapshot so a restarted host supplies its current map.
          if (!ready) {
            const loading = !!pending;
            pending = state;
            if (loading) return;
            return readHosted()
              .then(next => {
                if (stop !== exit || !pending) return;
                project = next;
                showMap(pending.checkpoint?.level ?? next.start);
                drawFrame(pending, slot);
                pending = undefined;
                canvasStyle.visibility = "";
                ready = true;
              })
              .catch(error => {
                if (stop === exit) {
                  exit();
                  fail(error);
                }
              });
          }
          render(state, slot);
          sendInput(room.send, !!state.joined[slot], ack);
        },
        reason => {
          if (stop === exit) {
            exit();
            fail(new Error(reason === "full" ? "Room full" : "Host disconnected"));
          }
        },
        profile?.traffic,
      );
      close = room.close;
    } else {
      const game = playerGame(project, true, i => live?.fired(i), profile?.physics);
      let state = game.initial();
      const draw = () => {
        live?.draw(state.world);
        render({ ...game.view(state, 0), players: state.world.players.slice(0, 1) });
      };
      draw();
      const timer = setInterval(() => {
        const input = command();
        state = profile
          ? profile.step(() => game.step(state, [input, null]))
          : game.step(state, [input, null]);
        const checkpoint = state.world.checkpoint;
        if (checkpoint && (current !== checkpoint.level || typeof input === "string"))
          showMap(checkpoint.level);
        else if (!checkpoint && typeof input === "string") showMap(current);
        draw();
      }, game.tickMs);
      close = () => clearInterval(timer);
    }
  }
  el("test").onclick = () => play(false);
  el("join").onclick = () => play(true);
  el("stop").onclick = () => stop?.();

  return {
    get active() {
      return !!stop;
    },
    exit() {
      stop?.();
    },
  };
}
