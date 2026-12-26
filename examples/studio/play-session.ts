import { timeline } from "./timeline.ts";
import { connect } from "../../src/client/connection.ts";
import type { Snapshot } from "../../src/game.ts";
import { controls, networkInput, score, secondControls } from "./controls.ts";
import { playerGame, type PlayerCommand as Command } from "./player-game.ts";
import type { PlayerState as State } from "./panels.ts";
import { playerUI, resultCard } from "./player-ui.ts";
import { projectLevel } from "../../src/project3d.ts";
import type { Level } from "../../src/level3d.ts";
import type { editorViewport } from "./editor.ts";
import { el, notice, fail } from "./editor-ui.ts";
import type { Project } from "../../src/project3d.ts";
import { inspector } from "./rules.ts";
import type { Workspace } from "./workspace.ts";

/** Own the solo timer or room connection until the player returns to the editor. */
export function bindPlaytest(
  canvas: HTMLCanvasElement,
  viewport: ReturnType<typeof editorViewport>,
  session: { readonly level: Level; readonly workspace: Workspace; readHosted(): Promise<Project> },
  /** Keep or report open Inspector changes. Return undefined to stay in the editor. */
  leaveEditor: () => string | undefined,
  refresh: () => void,
) {
  let stop: (() => void) | undefined;
  const canvasStyle = canvas.style;
  function play(mode: "solo" | "duo" | "hosted") {
    if (stop) return;
    const saved = leaveEditor();
    if (saved === undefined) return;
    const network = mode === "hosted";
    const duo = mode === "duo";
    // A stick that the author already holds must return to its centre first.
    const first = controls(() => !!stop, duo ? "wasd" : "both", el("pad"));
    const { command, checkpoint } = first;
    const second = duo ? secondControls(el("pad2")) : undefined;
    // Panels and quest choices belong to one seat. A reset is for both.
    let panels = 0;
    const showResult = resultCard(canvas, first.select);
    const drawUI = playerUI(el("playerUI"), choice => (panels ? second : first)?.select(choice));
    const profile = timeline(viewport, network);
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
    document.body.classList.toggle("duo", duo);
    viewport.labels(duo);
    el("pad").hidden = el("playbar").hidden = false;
    el("pad2").hidden = !duo;
    el("mode").textContent = network ? "Hosted match" : duo ? "Playtest · 2 players" : "Playtest";
    el("score").textContent = "Connecting…";
    notice(
      saved +
        (duo ? "P1: WASD or gamepad · P2: arrows · Esc to exit" : "WASD or arrows to move · Esc to exit"),
    );
    let close = () => {};
    const exit = () => {
      profile?.close();
      el("inspector").hidden = true;
      el("playerUI").replaceChildren();
      showResult();
      stop = undefined;
      close();
      first.unbind();
      second?.unbind();
      viewport.labels(false);
      canvasStyle.visibility = "";
      viewport.edit();
      document.body.classList.remove("playing", "duo");
      el("pad").hidden = el("pad2").hidden = el("seats").hidden = el("playbar").hidden = true;
      refresh();
      notice("Back in the editor");
    };
    stop = exit;
    /** Update the text at once. The viewport moves the picture to this snapshot. */
    function render(snapshot: Snapshot<State>, slot?: number) {
      const { state } = snapshot;
      if (state.checkpoint && current !== state.checkpoint.level) showMap(state.checkpoint.level);
      checkpoint(!!map.quest || !!state.checkpoint || !!state.environment);
      el("score").textContent = score(map, state, slot);
      drawUI(current, map.panels, state);
      showResult(state);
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
      viewport.receive(snapshot);
    }
    if (network) {
      let pending: Snapshot<State> | undefined;
      let ready = false;
      const sendInput = networkInput(command);
      const room = connect<State, Command>(
        snapshot => {
          const { state, slot, ack, tick } = snapshot;
          profile?.snapshot(tick, state);
          if (stop !== exit) return;
          // Fetch after the first snapshot so a restarted host supplies its current map.
          if (!ready) {
            const loading = !!pending;
            pending = snapshot;
            if (loading) return;
            return session
              .readHosted()
              .then(next => {
                if (stop !== exit || !pending) return;
                project = next;
                showMap(pending.state.checkpoint?.level ?? next.start);
                render(pending, slot);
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
          render(snapshot, slot);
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
      const game = playerGame(project, !duo, i => live?.fired(i), profile?.physics);
      let state = game.initial();
      let tick = 0;
      const draw = () => {
        const players = state.world.players.slice(0, duo ? 2 : 1);
        const view = game.view(state, panels);
        el("seats").hidden = !duo || !view.personal;
        render({ slot: 0, connected: players.map(() => true), tick, state: { ...view, players } });
      };
      const buttons = [el("seat1"), el("seat2")];
      function showSeat(next: number) {
        panels = next;
        buttons.forEach((button, i) => {
          button.setAttribute("aria-pressed", String(i === panels));
        });
      }
      buttons.forEach((button, i) => {
        button.onclick = () => {
          showSeat(i);
          draw();
        };
      });
      showSeat(0);
      live?.draw(state.world);
      draw();
      const timer = setInterval(() => {
        const input = command();
        const inputs = [input, second?.command() ?? null];
        tick++;
        state = profile ? profile.step(() => game.step(state, inputs)) : game.step(state, inputs);
        const checkpoint = state.world.checkpoint;
        if (checkpoint && (current !== checkpoint.level || typeof input === "string"))
          showMap(checkpoint.level);
        else if (!checkpoint && typeof input === "string") showMap(current);
        live?.draw(state.world);
        draw();
      }, game.tickMs);
      close = () => {
        clearInterval(timer);
        for (const button of buttons) button.onclick = null;
      };
    }
  }
  el("test").onclick = () => play("solo");
  el("duo").onclick = () => play("duo");
  el("join").onclick = () => play("hosted");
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
