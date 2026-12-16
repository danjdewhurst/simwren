import { openAssets } from "../../src/client/assets.ts";
import { connect } from "../../src/client/connection.ts";
import { bindControls, type Camera, canvas2d } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { sceneTracker } from "../../src/level.ts";
import { type Burrow, type Direction, doorAt, type Move, player } from "./game.ts";
import { cameraTarget, drawBurrow, names } from "./render.ts";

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
const titles: Record<string, string> = { meadow: "The Meadow", hollow: "The Hollow" };

// Load the declared sprite sheet before the first draw. Keep it when the page enters the back-forward cache.
const assets = await openAssets().catch(failed);
const sheet = await assets.sheet("sprites").catch(failed);
function failed(error: unknown): never {
  status.textContent = "Cannot load the sprites. Reload to try again.";
  throw error;
}
addEventListener("pagehide", event => {
  if (!event.persisted) assets.release();
});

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
  // A text equivalent of the scoreboard that the canvas draws.
  scores.textContent = names
    .map((name, i) => `${name}${i === slot ? " (you)" : ""} · ${connected[i] ? state.scores[i] : "—"}`)
    .join("   ");
  const { x, y } = player(state, slot);
  door.disabled = state.winner !== null || !doorAt(state.world, x, y);
  const message = connected.every(Boolean)
    ? "Two players · Gather every seed in both levels."
    : "Solo practice · Open a second tab to start a match.";
  if (status.textContent !== message) status.textContent = message;
}

// Each animation frame eases the camera toward the local wren and redraws with the browser clock.
// A level change moves the camera at once. Reduced motion stops the sprite clips and the easing.
const still = matchMedia("(prefers-reduced-motion: reduce)");
let camera: Required<Camera> | undefined;
let cameraLevel = "";
let previous: number | undefined;
function frame(now: number) {
  requestAnimationFrame(frame);
  const elapsed = now - (previous ?? now);
  previous = now;
  if (!latest) return;
  const target = cameraTarget(latest, board);
  const level = latest.state.world.level;
  if (!camera || level !== cameraLevel || still.matches) camera = target;
  else {
    const k = 1 - Math.exp(-elapsed / 120);
    camera = { x: camera.x + (target.x - camera.x) * k, y: camera.y + (target.y - camera.y) * k, zoom: 1 };
  }
  cameraLevel = level;
  board.dataset.cameraX = String(Math.round(camera.x));
  board.dataset.cameraY = String(Math.round(camera.y));
  drawBurrow(art, sheet, latest, { time: still.matches ? 0 : now, camera });
}
requestAnimationFrame(frame);

const room = connect<Burrow, Move>(show, reason => {
  scenes.end();
  status.textContent =
    reason === "full" ? "Room full. Two players are already here." : "Disconnected. Reload to rejoin.";
});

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
