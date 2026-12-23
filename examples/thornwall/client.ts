import { connect } from "../../src/client/connection.ts";
import { bindControls } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { createPredictor } from "../../src/predict.ts";
import { blend, draw, tile } from "./art.ts";
import { columns, game, type Move, refusal, refund, rows, type State, startLives, waves } from "./game.ts";

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Thornwall requires ${selector}`);
  return element;
}
const canvas = required<HTMLCanvasElement>("canvas");
const context = canvas.getContext("2d");
if (!context) throw new Error("Thornwall requires a 2D canvas");
const ctx = context;
const ready = required<HTMLButtonElement>("#ready");
const restart = required<HTMLButtonElement>("#restart");

/** Write text only when it changes, so a screen reader hears each message once. */
function setText(selector: string, text: string) {
  const element = required(selector);
  if (element.textContent !== text) element.textContent = text;
}

// Smoothing only. The room decides where each beetle walks.
const still = matchMedia("(prefers-reduced-motion: reduce)");
const display = createPredictor<State, Move>({
  tickMs: game.tickMs,
  ...(still.matches ? {} : { blend }),
});
let latest: Snapshot<State> | undefined;
let marker: number | null = null;
let connected = true;
// Keep the reason for a refused tile on screen until the player acts again.
let notice = "";

function status({ state, connected: seats }: Snapshot<State>) {
  if (state.outcome === "won") return `The nest is safe with ${state.lives} of ${startLives} eggs. You win!`;
  if (state.outcome === "lost") return `The beetles took the nest in wave ${state.wave}.`;
  if (notice) return notice;
  if (!seats.every(Boolean))
    return "Solo practice. Open a second tab to play together. The garden then resets.";
  return state.rest > 0
    ? "Plant thorns before the beetles arrive."
    : "Beetles are in the garden. You can still plant thorns.";
}

function show(snapshot: Snapshot<State>) {
  if (latest && latest.state.outcome !== snapshot.state.outcome) notice = "";
  latest = snapshot;
  display.receive(snapshot, performance.now());
  const { state, slot } = snapshot;
  setText("#who", slot === 0 ? "You plant orange discs" : "You plant blue squares");
  setText("#wave", `${state.wave} of ${waves}`);
  setText("#lives", `${state.lives} of ${startLives} eggs`);
  setText("#mine", String(state.coins[slot] ?? 0));
  setText("#theirs", String(state.coins[1 - slot] ?? 0));
  setText("#status", status(snapshot));
  ready.disabled = state.outcome !== null || state.rest === 0;
  restart.disabled = state.outcome === null;
}

const room = connect<State, Move>(show, reason => {
  connected = false;
  ready.disabled = restart.disabled = true;
  setText(
    "#status",
    reason === "full" ? "Room full. Two players are already here." : "Disconnected. Reload to rejoin.",
  );
});

function owns(state: State, slot: number, cell: number) {
  return !state.outcome && state.thorns.some(thorn => thorn.cell === cell && thorn.owner === slot);
}

function use(cell: number) {
  if (!latest || !connected) return;
  const { state, slot } = latest;
  marker = cell;
  if (owns(state, slot, cell)) {
    room.send({ sell: cell });
    notice = `You dug up a thorn for ${refund} coins.`;
  } else {
    // The room checks the tile again. This check only explains a refusal without a round trip.
    notice = refusal(state, slot, cell) ?? "";
    if (!notice) room.send({ build: cell });
  }
  setText("#status", status(latest));
}

function cellAt(event: PointerEvent) {
  const box = canvas.getBoundingClientRect();
  const x = Math.floor(((event.clientX - box.left) / box.width) * columns);
  const y = Math.floor(((event.clientY - box.top) / box.height) * rows);
  return x < 0 || y < 0 || x >= columns || y >= rows ? null : y * columns + x;
}
canvas.addEventListener("pointermove", event => {
  if (event.pointerType !== "touch") marker = cellAt(event);
});
canvas.addEventListener("pointerleave", () => {
  if (document.activeElement !== canvas) marker = null;
});
canvas.addEventListener("click", event => {
  const cell = cellAt(event as PointerEvent);
  if (cell !== null) use(cell);
});
const steps: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};
canvas.addEventListener("keydown", event => {
  const step = steps[event.key];
  if (step) {
    event.preventDefault();
    const from = marker ?? Math.floor(rows / 2) * columns + Math.floor(columns / 2);
    const x = Math.min(columns - 1, Math.max(0, (from % columns) + step[0]));
    const y = Math.min(rows - 1, Math.max(0, Math.floor(from / columns) + step[1]));
    marker = y * columns + x;
    if (!latest) return;
    const reason = refusal(latest.state, latest.slot, marker);
    notice = `Column ${x + 1}, row ${y + 1}. ${owns(latest.state, latest.slot, marker) ? "Your thorn. Press Enter to dig it up." : (reason ?? "You can plant here.")}`;
    setText("#status", status(latest));
  } else if ((event.key === "Enter" || event.key === " ") && !event.repeat && marker !== null) {
    event.preventDefault();
    use(marker);
  }
});
bindControls([
  { button: ready, run: () => room.send("ready") },
  { button: restart, run: () => room.send("restart") },
]);

canvas.width = columns * tile;
canvas.height = rows * tile;
function frame(time: number) {
  const state = display.view(time);
  if (state && latest) {
    const { state: now, slot } = latest;
    const allowed = marker !== null && (owns(now, slot, marker) || !refusal(now, slot, marker));
    draw(ctx, state, marker === null ? null : { cell: marker, allowed });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
