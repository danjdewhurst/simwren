import { connect } from "../../src/client/connection.ts";
import { canvas2d } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { createPredictor } from "../../src/predict.ts";
import { columns, rows, type Field, type Point } from "./game.ts";
import { motion } from "./motion.ts";

function required<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`Seed Dash requires ${name}`);
  return value;
}

const board = required(document.querySelector("canvas"), "a canvas");
const { ctx, rect, grid } = canvas2d(board);
const status = required(document.querySelector("#status"), "#status");
const network = required(document.querySelector("#network"), "#network");
const names = ["Coral", "Sky"];
const tile = board.width / columns;

// #motion=off shows each snapshot as it arrives. #motion=smooth interpolates between snapshots.
// The default also predicts this player's moves. Scores and the seed always come from the room.
// The fragment stays in the browser, so the host still serves the exact root path.
const mode = new URLSearchParams(location.hash.slice(1)).get("motion");
const display = createPredictor<Field, Point>({
  tickMs: motion.tickMs,
  distance: motion.distance,
  ...(mode === "off" ? {} : { blend: motion.blend }),
  ...(mode === "off" || mode === "smooth" ? {} : { predict: motion.predict }),
});
const label = mode === "off" ? "Prediction off" : mode === "smooth" ? "Smoothing only" : "Prediction on";
let room: Snapshot<Field> | undefined;
let frame = 0;
let shownDelay = "";

function draw({ slot, connected, state }: Snapshot<Field>, birds: Field["birds"]) {
  grid(columns, rows, ({ column, row, x, y, width, height }) => {
    rect(x, y, width, height, (column + row) % 2 ? "#2b5946" : "#305f4b");
    if ((column * 5 + row * 3) % 7 === 0) {
      rect(x + 4, y + 17, 2, 3, "#518064");
      rect(x + 7, y + 15, 2, 4, "#518064");
    }
  });
  const sx = state.seed.x * tile,
    sy = state.seed.y * tile;
  rect(sx + 6, sy + 9, 12, 10, "#d78132");
  rect(sx + 8, sy + 7, 8, 10, "#ffda5e");
  rect(sx + 10, sy + 8, 3, 4, "#fff9c0");
  rect(sx + 12, sy + 4, 6, 3, "#c5f27f");

  state.birds.forEach((score, i) => {
    const label = required(document.querySelector(i ? "#sky" : "#coral"), "a score label");
    label.textContent = names[i] + (i === slot ? " (you)" : "") + " · " + (connected[i] ? score.score : "—");
    const b = birds[i];
    if (!connected[i] || !b) return;
    const color = i ? "#82d5ff" : "#ff946c";
    ctx.save();
    ctx.translate(b.x * tile + 12, b.y * tile + 12);
    const shared = birds.some((other, j) => j !== i && connected[j] && b.x === other.x && b.y === other.y);
    if (shared) {
      ctx.translate(i ? 6 : -6, 0);
      ctx.scale(0.55, 0.55);
    }
    if (i) ctx.scale(-1, 1);
    rect(-7, 7, 14, 2, "#183e34");
    rect(-10, -4, 6, 4, color);
    rect(-7, -2, 13, 8, color);
    rect(-1, -7, 8, 9, color);
    rect(-2, 1, 8, 5, "#fff1cf");
    rect(-6, -1, 6, 4, i ? "#3c85bd" : "#bc5845");
    rect(3, -5, 2, 3, "#102b2a");
    rect(7, -3, 4, 2, "#ffd55d");
    if (slot === i) rect(-3, -11, 6, 2, "#fff7db");
    ctx.restore();
  });
  const message =
    state.winner !== null
      ? names[state.winner] + " wins! New round soon."
      : connected.every(Boolean)
        ? "Two players · Race for the gold seed."
        : "Solo practice · Open a second tab to start a match.";
  if (status.textContent !== message) status.textContent = message;
}

// Draw the room's snapshot with the birds where this player's display shows them.
function paint() {
  const now = performance.now();
  const shown = display.view(now);
  if (room && shown) draw(room, shown.birds);
  const { responseMs } = display.stats();
  const delay = responseMs === undefined ? label : `${label} · Delay ${Math.round(responseMs)} ms`;
  if (delay !== shownDelay) network.textContent = shownDelay = delay;
}
function loop() {
  paint();
  frame = requestAnimationFrame(loop);
}

const connection = connect<Field, Point>(
  snapshot => {
    room = snapshot;
    display.receive(snapshot, performance.now());
    paint();
    if (!frame) frame = requestAnimationFrame(loop);
  },
  reason => {
    cancelAnimationFrame(frame);
    frame = 0;
    display.reset();
    status.textContent =
      reason === "full" ? "Room full. Two players are already here." : "Disconnected. Reload to rejoin.";
  },
);
board.onpointerdown = event => {
  const box = board.getBoundingClientRect();
  const target = {
    x: Math.floor(((event.clientX - box.left) * columns) / box.width),
    y: Math.floor(((event.clientY - box.top) * rows) / box.height),
  };
  display.input(connection.send(target), target, performance.now());
};
