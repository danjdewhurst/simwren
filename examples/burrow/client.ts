import { type Assets, openAssets } from "../../src/client/assets.ts";
import { connect } from "../../src/client/connection.ts";
import { bindControls, type Camera, canvas2d, type Sheet } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { sceneTracker } from "../../src/level.ts";
import { type Burrow, type Direction, doorAt, type Move, player } from "./game.ts";
import { cameraTarget, describe, drawBurrow, focus, nextCamera, result, titles } from "./render.ts";

function required<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`Burrow Run requires ${name}`);
  return value;
}

const board = required(document.querySelector("canvas"), "a canvas");
const art = canvas2d(board);
// Scale pixel art without blur or bleed from neighboring sheet frames.
art.ctx.imageSmoothingEnabled = false;
const status = required(document.querySelector<HTMLElement>("#status"), "#status");
const scene = required(document.querySelector<HTMLElement>("#scene"), "#scene");
const scores = required(document.querySelector<HTMLElement>("#scores"), "#scores");
const door = required(document.querySelector<HTMLButtonElement>("#door"), "#door");

// #status is a polite live region. Write it only when its words change, so each change is announced once.
let message = "Connecting…";
let notice = "";
function showStatus() {
  const text = notice ? `${message} ${notice}` : message;
  if (status.textContent !== text) status.textContent = text;
}

function setText(node: HTMLElement, value: string) {
  if (node.textContent !== value) node.textContent = value;
}

// Display state lives here, outside game state. The tracker announces each scene once.
const scenes = sceneTracker({
  enter(level) {
    scene.textContent = titles[level] ?? level;
    board.dataset.scene = level;
  },
  leave() {
    scene.textContent = "";
  },
});

let latest: Snapshot<Burrow> | undefined;
function show(snapshot: Snapshot<Burrow>) {
  const { slot, connected, state } = snapshot;
  latest = snapshot;
  scenes.show(state.world.level);
  // The visible text equivalent of the canvas: scores, the partner and the seeds left.
  const lines = describe(snapshot);
  while (scores.children.length < lines.length) scores.append(document.createElement("li"));
  for (const [i, line] of lines.entries()) setText(scores.children[i] as HTMLElement, line);
  const { x, y } = player(state, slot);
  door.disabled = state.winner !== null || !doorAt(state.world, x, y);
  // After a draw failure, keep its message: later snapshots must not hide why the picture stopped.
  if (failed) return;
  const outcome = result(state, slot);
  message = outcome
    ? `${outcome} A new round starts soon.`
    : connected.every(Boolean)
      ? "Two players · Gather every seed in both levels."
      : "Solo practice · Open a second tab to start a match.";
  showStatus();
}

// Connect first, so the game stays playable while the sprites load or if they fail. Simple shapes stand in
// until the sheet is ready. Keep the assets when the page enters the back-forward cache.
let running = true;
let failed = false;
const room = connect<Burrow, Move>(show, reason => {
  running = false;
  scenes.end();
  message =
    reason === "full" ? "Room full. Two players are already here." : "Disconnected. Reload to rejoin.";
  notice = "";
  showStatus();
});

let assets: Assets | undefined;
let sheet: Sheet | null = null;
openAssets()
  .then(loaded => {
    assets = loaded;
    return loaded.sheet("sprites");
  })
  .then(
    loaded => {
      sheet = loaded;
    },
    (error: unknown) => {
      console.warn("Burrow Run cannot load its sprites.", error);
      if (!running) return;
      notice = "The sprites did not load, so circles show the wrens and seeds.";
      showStatus();
    },
  );
addEventListener("pagehide", event => {
  if (!event.persisted) assets?.release();
});

// Each animation frame moves the camera toward the local wren and redraws with the browser clock. Reduced
// motion stops the sprite clips and keeps the camera still until the wren comes near the view edge. The loop
// stops after a disconnect or a draw failure.
const still = matchMedia("(prefers-reduced-motion: reduce)");
let camera: Required<Camera> | undefined;
let cameraLevel = "";
let previous: number | undefined;
function frame(now: number) {
  if (!running) return;
  const elapsed = now - (previous ?? now);
  previous = now;
  if (latest) {
    try {
      const level = latest.state.world.level;
      camera = nextCamera(camera, cameraTarget(latest, board), {
        levelChanged: level !== cameraLevel,
        elapsed,
        reduced: still.matches,
        focus: focus(latest),
        canvas: board,
      });
      cameraLevel = level;
      const cameraX = String(Math.round(camera.x));
      const cameraY = String(Math.round(camera.y));
      if (board.dataset.cameraX !== cameraX) board.dataset.cameraX = cameraX;
      if (board.dataset.cameraY !== cameraY) board.dataset.cameraY = cameraY;
      drawBurrow(art, sheet, latest, { time: still.matches ? 0 : now, camera });
    } catch (error) {
      // A sheet that does not fit the clips throws RangeError before it draws. Circles can still show the game.
      if (sheet && error instanceof RangeError) {
        console.warn("Burrow Run sprites do not match the game.", error);
        sheet = null;
        notice = "The sprites do not match the game, so circles show the wrens and seeds.";
        showStatus();
        requestAnimationFrame(frame);
        return;
      }
      running = false;
      failed = true;
      message = "Cannot draw the game. Reload to try again.";
      notice = "";
      showStatus();
      console.error(error);
      return;
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

const keys: Record<Direction, string> = {
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
};
bindControls([
  ...(Object.keys(keys) as Direction[]).map(move => ({
    button: required(
      document.querySelector<HTMLButtonElement>(`[data-move="${move}"]`),
      `the ${move} button`,
    ),
    key: keys[move],
    run: () => room.send({ move }),
  })),
  { button: door, key: "e", run: () => room.send({ door: true }) },
]);
