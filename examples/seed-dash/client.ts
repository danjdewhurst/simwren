import { connect } from "../../src/client/connection.ts";
import { bindReplay, canvas2d } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { createPredictor } from "../../src/predict.ts";
import { columns, rows, type Field, type Point } from "./game.ts";
import { displayOptions, scene } from "./motion.ts";

function required<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`Seed Dash requires ${name}`);
  return value;
}

const board = required(document.querySelector("canvas"), "a canvas");
const { ctx, rect, grid } = canvas2d(board);
const status = required(document.querySelector("#status"), "#status");
const network = required(document.querySelector("#network"), "#network");
const scores = [
  required(document.querySelector("#coral"), "#coral"),
  required(document.querySelector("#sky"), "#sky"),
];
const tile = board.width / columns;

// #motion=off shows each snapshot as it arrives. #motion=smooth interpolates between snapshots.
// The default also predicts this player's moves. Under reduced motion it moves birds in whole tiles unless the
// fragment names a mode. The page reads both once, at load. Scores and the seed always come from the room.
// The fragment stays in the browser, so the host still serves the exact root path.
const { options, label } = displayOptions(
  new URLSearchParams(location.hash.slice(1)).get("motion"),
  matchMedia("(prefers-reduced-motion: reduce)").matches,
);
const display = createPredictor<Field, Point>(options);
let room: Snapshot<Field> | undefined;
let frame = 0;
let shownDelay = "";

function draw(room: Snapshot<Field>, shown: Field) {
  const { slot, connected } = room;
  const { birds, seed, labels, message } = scene(room, shown);
  grid(columns, rows, ({ column, row, x, y, width, height }) => {
    rect(x, y, width, height, (column + row) % 2 ? "#2b5946" : "#305f4b");
    if ((column * 5 + row * 3) % 7 === 0) {
      rect(x + 4, y + 17, 2, 3, "#518064");
      rect(x + 7, y + 15, 2, 4, "#518064");
    }
  });
  const sx = seed.x * tile,
    sy = seed.y * tile;
  rect(sx + 6, sy + 9, 12, 10, "#d78132");
  rect(sx + 8, sy + 7, 8, 10, "#ffda5e");
  rect(sx + 10, sy + 8, 3, 4, "#fff9c0");
  rect(sx + 12, sy + 4, 6, 3, "#c5f27f");

  labels.forEach((text, i) => {
    const score = scores[i];
    if (score && score.textContent !== text) score.textContent = text;
  });
  birds.forEach((b, i) => {
    if (!connected[i]) return;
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
  if (status.textContent !== message) status.textContent = message;
}

// Draw the room's snapshot with the birds where this player's display shows them.
let replayFrame: Snapshot<Field> | undefined;
function paint() {
  const now = performance.now();
  const shown = display.view(now);
  if (!replayFrame && room && shown) draw(room, shown);
  const { responseMs } = display.stats();
  const delay = responseMs === undefined ? label : `${label} · Delay ${Math.round(responseMs)} ms`;
  if (delay !== shownDelay) network.textContent = shownDelay = delay;
}
function loop() {
  paint();
  frame = requestAnimationFrame(loop);
}

export function start(chat?: {
  receive: (data: ArrayBuffer) => void;
  close: () => void;
  roster: (snapshot: Snapshot<Field>) => void;
}) {
  const replay = bindReplay<Field>(
    required(document.getElementById("replay"), "#replay"),
    options.tickMs,
    frame => {
      const returning = !!replayFrame && !frame;
      replayFrame = frame;
      if (frame) draw(frame, frame.state);
      else if (returning && room) draw(room, room.state);
      board.style.cursor = frame ? "default" : "crosshair";
    },
  );
  const connection = connect<Field, Point>(
    snapshot => {
      chat?.roster(snapshot);
      // A new round resets the field clock even when the room clock continues.
      if (room && snapshot.state.tick < room.state.tick) replay.reset();
      room = snapshot;
      replay.receive(snapshot);
      display.receive(snapshot, performance.now());
      paint();
      if (!frame) frame = requestAnimationFrame(loop);
    },
    reason => {
      chat?.close();
      cancelAnimationFrame(frame);
      frame = 0;
      display.reset();
      replay.reset();
      // The delay belongs to the closed connection.
      network.textContent = shownDelay = label;
      status.textContent =
        reason === "full" ? "Room full. Two players are already here." : "Disconnected. Reload to rejoin.";
    },
    undefined,
    chat?.receive,
  );
  board.onpointerdown = event => {
    if (replay.active) return;
    const box = board.getBoundingClientRect();
    const target = {
      x: Math.floor(((event.clientX - box.left) * columns) / box.width),
      y: Math.floor(((event.clientY - box.top) * rows) / box.height),
    };
    display.input(connection.send(target), target, performance.now());
  };

  return connection;
}
if (!document.querySelector("#chat")) start();
