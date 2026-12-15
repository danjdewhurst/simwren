import type { Snapshot } from "../../src/game.ts";
import { columns, rows, type Field } from "./game.ts";

function required<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`Seed Dash requires ${name}`);
  return value;
}

const board = required(document.querySelector("canvas"), "a canvas");
const ctx = required(board.getContext("2d"), "a 2D context");
const status = required(document.querySelector("#status"), "#status");
const socket = new WebSocket(new URL("/play", location.href));
const names = ["Coral", "Sky"];
const tile = board.width / columns;

function rect(x: number, y: number, w: number, h: number, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function draw({ slot, connected, state }: Snapshot<Field>) {
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      rect(x * tile, y * tile, tile, tile, (x + y) % 2 ? "#2b5946" : "#305f4b");
      if ((x * 5 + y * 3) % 7 === 0) {
        rect(x * tile + 4, y * tile + 17, 2, 3, "#518064");
        rect(x * tile + 7, y * tile + 15, 2, 4, "#518064");
      }
    }
  }
  const sx = state.seed.x * tile,
    sy = state.seed.y * tile;
  rect(sx + 6, sy + 9, 12, 10, "#d78132");
  rect(sx + 8, sy + 7, 8, 10, "#ffda5e");
  rect(sx + 10, sy + 8, 3, 4, "#fff9c0");
  rect(sx + 12, sy + 4, 6, 3, "#c5f27f");

  state.birds.forEach((b, i) => {
    const label = required(document.querySelector(i ? "#sky" : "#coral"), "a score label");
    label.textContent = names[i] + (i === slot ? " (you)" : "") + " · " + (connected[i] ? b.score : "—");
    if (!connected[i]) return;
    const color = i ? "#82d5ff" : "#ff946c";
    ctx.save();
    ctx.translate(b.x * tile + 12, b.y * tile + 12);
    const shared = state.birds.some(
      (other, j) => j !== i && connected[j] && b.x === other.x && b.y === other.y,
    );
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

socket.onmessage = event => draw(JSON.parse(event.data));
socket.onclose = event => {
  status.textContent =
    event.code === 4001 ? "Room full. Two players are already here." : "Disconnected. Reload to rejoin.";
};
board.onpointerdown = event => {
  if (socket.readyState !== WebSocket.OPEN) return;
  const box = board.getBoundingClientRect();
  socket.send(
    JSON.stringify({
      x: Math.floor(((event.clientX - box.left) * columns) / box.width),
      y: Math.floor(((event.clientY - box.top) * rows) / box.height),
    }),
  );
};
