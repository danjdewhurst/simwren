import { type Assets, openAssets } from "../../src/client/assets.ts";
import { connect } from "../../src/client/connection.ts";
import { bindControls, type Camera, canvas2d, type Sheet } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { sceneTracker, solid } from "../../src/level.ts";
import { tileGlide } from "../glide.ts";
import { walkControl, walkInput } from "../walk.ts";
import { type Burrow, type Direction, directions, doorAt, game, levels, type Move, player } from "./game.ts";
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
const wrens = tileGlide(game.tickMs);
/** The latest snapshot with each wren where this frame draws it, on the way to its tile. */
function glided(snapshot: Snapshot<Burrow>, elapsed: number): Snapshot<Burrow> {
  const { state } = snapshot;
  const entities = state.world.entities.map(entity =>
    entity.kind === "player" ? { ...entity, ...wrens.move(entity.id, entity, elapsed) } : entity,
  );
  return { ...snapshot, state: { ...state, world: { ...state.world, entities } } };
}
const walk = walkInput();
// The last press or door command. The room keeps one command per tick, so the next one waits for its answer.
let sent = 0;
let epoch: unknown;
function step() {
  if (!latest || !running || latest.state.winner !== null) return false;
  if ((latest.ack ?? 0) < sent) return true;
  const move = walk.pressed();
  if (move) sent = room.send({ move }) || 0;
  return move !== undefined;
}
/** Send one step per snapshot while a direction stays down. */
function keepWalking() {
  if (!latest) return;
  const { state, slot } = latest;
  const { x, y } = player(state, slot);
  const level = levels.get(state.world.level);
  const move = walk.repeat(performance.now(), direction => {
    const [dx, dy] = directions[direction];
    return level !== undefined && !solid(level, x + dx, y + dy);
  });
  if (move) room.send({ move });
}

function show(snapshot: Snapshot<Burrow>) {
  const { slot, connected, state } = snapshot;
  // Presses for one level mean nothing in the next one. A partner can use a door at any time.
  if (latest && latest.state.world.level !== state.world.level) walk.drop();
  latest = snapshot;
  // After a private room pauses, the old connection never answers.
  const current = "epoch" in snapshot && snapshot.epoch;
  if (epoch !== current) sent = 0;
  epoch = current;
  wrens.receive(`${epoch} ${state.world.level}`, state.tick);
  if (!running && !failed) {
    // The same page can join another private room.
    running = true;
    drawing = requestAnimationFrame(frame);
  }
  scenes.show(state.world.level);
  if (state.winner !== null) walk.clear();
  else if (!step()) keepWalking();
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
let drawing = 0;
const room = connect<Burrow, Move>(show, reason => {
  running = false;
  cancelAnimationFrame(drawing);
  epoch = undefined;
  wrens.clear();
  walk.clear();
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

// Each animation frame moves the wrens toward their tiles and the camera toward the local wren, then redraws with
// the browser clock. Reduced motion shows each wren on its latest tile, stops the sprite clips and keeps the camera
// still until the wren comes near the view edge. The loop stops after a disconnect or a draw failure.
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
      if (still.matches) wrens.clear();
      const view = glided(latest, elapsed);
      const level = view.state.world.level;
      camera = nextCamera(camera, cameraTarget(view, board), {
        levelChanged: level !== cameraLevel,
        elapsed,
        reduced: still.matches,
        focus: focus(view),
        canvas: board,
      });
      cameraLevel = level;
      const cameraX = String(Math.round(camera.x));
      const cameraY = String(Math.round(camera.y));
      if (board.dataset.cameraX !== cameraX) board.dataset.cameraX = cameraX;
      if (board.dataset.cameraY !== cameraY) board.dataset.cameraY = cameraY;
      drawBurrow(art, sheet, view, { time: still.matches ? 0 : now, camera });
    } catch (error) {
      // A sheet that does not fit the clips throws RangeError before it draws. Circles can still show the game.
      if (sheet && error instanceof RangeError) {
        console.warn("Burrow Run sprites do not match the game.", error);
        sheet = null;
        notice = "The sprites do not match the game, so circles show the wrens and seeds.";
        showStatus();
        drawing = requestAnimationFrame(frame);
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
  drawing = requestAnimationFrame(frame);
}
drawing = requestAnimationFrame(frame);

const keys: Record<Direction, string> = { up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD" };
function direction(move: Direction) {
  const name = move[0]?.toUpperCase() + move.slice(1);
  const button = required(
    document.querySelector<HTMLButtonElement>(`[data-move="${move}"]`),
    `the ${move} button`,
  );
  return { ...walkControl(button, move, walk, step), key: `Arrow${name}`, codes: [keys[move]] };
}
// The controls end each hold here. Drop the presses that wait too.
addEventListener("blur", walk.clear);
addEventListener("pagehide", walk.clear);
document.addEventListener("visibilitychange", walk.clear);
bindControls([
  ...(Object.keys(directions) as Direction[]).map(direction),
  {
    button: door,
    key: "e",
    run() {
      // The door wins over steps that still wait.
      walk.clear();
      sent = room.send({ door: true }) || 0;
    },
  },
]);
