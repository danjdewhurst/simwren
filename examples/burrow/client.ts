import { type Assets, openAssets } from "../../src/client/assets.ts";
import { connect } from "../../src/client/connection.ts";
import { bindControls, type Camera, canvas2d, type Sheet } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { sceneTracker, solid } from "../../src/level.ts";
import { type Burrow, type Direction, directions, doorAt, levels, type Move, player } from "./game.ts";
import { cameraTarget, describe, drawBurrow, focus, nextCamera, result, titles } from "./render.ts";
import { walkInput } from "./walk.ts";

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
const walk = walkInput();
// The last press or door command. The room keeps one command per tick, so the next one waits for its answer.
let sent = 0;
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
const room = connect<Burrow, Move>(show, reason => {
  running = false;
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

const keys: Record<Direction, string> = { up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD" };
function direction(move: Direction) {
  const name = move[0]?.toUpperCase() + move.slice(1);
  const button = required(
    document.querySelector<HTMLButtonElement>(`[data-move="${move}"]`),
    `the ${move} button`,
  );
  // A hold already takes the first step, so the click that follows it must not take another one. The click of a
  // pointer comes after its release. The click of a shortcut comes in the same task.
  let pointed = false;
  let pointerClick = false;
  let shortcut = false;
  button.addEventListener("pointerdown", () => {
    pointed = true;
  });
  button.addEventListener("click", event => {
    pointerClick = pointed && event.detail > 0;
    pointed = false;
  });
  return {
    button,
    key: `Arrow${name}`,
    codes: [keys[move]],
    hold(down: boolean) {
      if (!down) return walk.release(move);
      walk.press(move, performance.now());
      step();
      shortcut = true;
      queueMicrotask(() => {
        shortcut = false;
      });
    },
    // Enter, Space, assistive technology and a second key for a held direction take one step.
    run() {
      if (pointerClick || shortcut) return;
      walk.tap(move);
      step();
    },
  };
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
