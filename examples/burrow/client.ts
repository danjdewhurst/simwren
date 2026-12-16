import { connect } from "../../src/client/connection.ts";
import { bindControls, canvas2d } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { sceneTracker, tileAt } from "../../src/level.ts";
import { type Burrow, type Direction, doorAt, levels, type Move, player } from "./game.ts";

function required<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`Burrow Run requires ${name}`);
  return value;
}

const board = required(document.querySelector("canvas"), "a canvas");
const { rect, grid, text } = canvas2d(board);
const status = required(document.querySelector<HTMLElement>("#status"), "#status");
const scene = required(document.querySelector<HTMLElement>("#scene"), "#scene");
const scores = required(document.querySelector<HTMLElement>("#scores"), "#scores");
const door = required(document.querySelector<HTMLButtonElement>("#door"), "#door");
const names = ["Coral", "Sky"];
const colors = ["#ff946c", "#82d5ff"];
const palette: Record<string, [string, string]> = {
  wall: ["#3b2a20", "#4a3628"],
  grass: ["#2b5946", "#305f4b"],
  moss: ["#284636", "#2d4d3b"],
  water: ["#1d4f6b", "#225a78"],
};
const titles: Record<string, string> = { meadow: "The Meadow", hollow: "The Hollow" };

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

function draw(snapshot: Snapshot<Burrow>) {
  const { slot, connected, state } = snapshot;
  const level = required(levels.get(state.world.level) ?? null, `level ${state.world.level}`);
  scenes.show(level.id);
  const width = level.tiles[0]?.length ?? 1;
  const size = board.width / width;
  grid(width, level.tiles.length, ({ column, row, x, y, width: w, height: h }) => {
    const shades = palette[tileAt(level, column, row)?.name ?? "wall"] ?? ["#000", "#000"];
    rect(x, y, w, h, shades[(column + row) % 2] as string);
  });
  for (const entity of state.world.entities) {
    const x = entity.x * size,
      y = entity.y * size;
    if (entity.kind === "door") {
      rect(x + 4, y + 2, size - 8, size - 2, "#1a120c");
      rect(x + 6, y + 4, size - 12, size - 4, "#7a4d2b");
    } else if (entity.kind === "seed") {
      rect(x + 8, y + 9, 8, 8, "#d78132");
      rect(x + 10, y + 7, 4, 8, "#ffda5e");
    }
  }
  state.world.entities.forEach(entity => {
    if (entity.kind !== "player") return;
    const index = Number(entity.id.slice("player-".length));
    if (!connected[index]) return;
    const offset = index ? 3 : -3;
    rect(entity.x * size + 6 + offset, entity.y * size + 6, size - 12, size - 10, colors[index] as string);
    if (index === slot) rect(entity.x * size + 9 + offset, entity.y * size + 2, size - 18, 2, "#fff7db");
  });
  if (state.winner !== null) {
    rect(0, board.height / 2 - 18, board.width, 36, "#102b2acc");
    const label = state.winner === "draw" ? "A shared harvest!" : `${names[state.winner]} gathers the most!`;
    text(label, board.width / 2, board.height / 2, "bold 16px system-ui", "#ffde89");
  }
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

const room = connect<Burrow, Move>(draw, reason => {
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
