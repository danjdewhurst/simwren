import { connect } from "../../src/client/connection.ts";
import { bindControls, bindTiles } from "../../src/client/ui.ts";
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
const solo = required<HTMLElement>("#solo");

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
let connected = true;
// Keep the reason for a refused tile on screen until the player acts again.
let notice = "";

function status({ state }: Snapshot<State>) {
  if (state.outcome === "won") return `The nest is safe with ${state.lives} of ${startLives} eggs. You win!`;
  if (state.outcome === "lost") return `The beetles took the nest in wave ${state.wave}.`;
  if (notice) return notice;
  return resting(state)
    ? "Plant thorns before the beetles arrive."
    : "Beetles are in the garden. You can still plant thorns.";
}

const resting = (state: State) => state.rest > 0;

function show(snapshot: Snapshot<State>) {
  // A new phase is news, and a new roster resets the garden. Both replace an older notice.
  const news = ({ state, connected }: Snapshot<State>) => `${state.outcome} ${resting(state)} ${connected}`;
  if (latest && news(latest) !== news(snapshot)) notice = "";
  latest = snapshot;
  // The same page can join another private room after it leaves one.
  connected = true;
  display.receive(snapshot, performance.now());
  const { state, slot } = snapshot;
  setText("#who", slot === 0 ? "You plant orange discs" : "You plant blue squares");
  setText("#wave", `${state.wave} of ${waves}`);
  setText("#lives", `${state.lives} of ${startLives} eggs`);
  setText("#mine", String(state.coins[slot] ?? 0));
  setText("#theirs", String(state.coins[1 - slot] ?? 0));
  setText("#next", resting(state) ? "Next wave" : "Beetles left");
  setText(
    "#left",
    resting(state)
      ? `${Math.ceil((state.rest * game.tickMs) / 1000)} s`
      : String(state.coming + state.beetles.length),
  );
  setText("#status", status(snapshot));
  solo.hidden = snapshot.connected.every(Boolean);
  ready.disabled = state.outcome !== null || !resting(state);
  restart.disabled = state.outcome === null;
}

const room = connect<State, Move>(show, reason => {
  connected = false;
  notice = "";
  ready.disabled = restart.disabled = solo.hidden = true;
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

const tiles = bindTiles(canvas, {
  columns,
  rows,
  select: ({ column, row }) => use(row * columns + column),
  change(tile, source) {
    if (!tile || source !== "key" || !latest || !connected) return;
    const cell = tile.row * columns + tile.column;
    const reason = refusal(latest.state, latest.slot, cell);
    notice = `Column ${tile.column + 1}, row ${tile.row + 1}. ${owns(latest.state, latest.slot, cell) ? "Your thorn. Press Enter to dig it up." : (reason ?? "You can plant here.")}`;
    setText("#status", status(latest));
  },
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
    const marker = tiles.tile && tiles.tile.row * columns + tiles.tile.column;
    const allowed = marker !== null && (owns(now, slot, marker) || !refusal(now, slot, marker));
    draw(ctx, state, marker === null ? null : { cell: marker, allowed });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
