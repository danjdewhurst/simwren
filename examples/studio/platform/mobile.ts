import { parseProject } from "../../../src/project3d.ts";
import { playerGame, type PlayerCommand } from "../player-game.ts";
import type { PlayerState } from "../panels.ts";
import type { Snapshot } from "../../../src/game.ts";

// This module replaces the public connection only inside the APK.
export function connect(
  draw: (snapshot: Snapshot<PlayerState>) => Promise<void>,
  closed: (reason: "full" | "disconnected") => void,
) {
  const mode = document.querySelector<HTMLButtonElement>("#mode");
  if (mode) {
    mode.hidden = false;
    mode.textContent = "Join USB game";
    mode.onclick = () => {
      location.assign("http://127.0.0.1:3185/");
    };
  }

  const notice = document.querySelector("#notice");
  if (notice)
    notice.textContent =
      "Offline game paused. Join the desktop game over USB to play together. A mode change restarts play.";
  let input: PlayerCommand | null = null;
  let sequence = 0;

  async function start() {
    const project = parseProject(await (await fetch("/level.json")).json());
    const game = playerGame(project, true);
    let state = game.initial();
    let tick = 0;
    const connected = Array.from({ length: game.slots }, (_, i) => i === 0);
    const active = () => !document.hidden && !document.querySelector("#break[open]");
    async function frame() {
      if (active()) {
        await draw({ state: game.view(state, 0), slot: 0, connected, ack: sequence, tick });
        if (active()) {
          const command = input;
          input = null;
          const valid =
            command !== null && game.accepts(command) && (!game.legal || game.legal(state, 0, command));
          state = game.step(
            state,
            connected.map(local => (local && valid ? command : null)),
          );
          tick++;
        } else input = null;
      }
      window.setTimeout(() => frame().catch(fail), game.tickMs);
    }
    await frame();
  }
  function fail() {
    closed("disconnected");
  }
  start().catch(fail);
  return {
    send(value: PlayerCommand) {
      input = value;
      return ++sequence;
    },
  };
}
