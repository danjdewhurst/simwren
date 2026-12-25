import { connect } from "../../src/client/connection.ts";
import { bindMovement, observeCanvas } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { createPredictor } from "../../src/predict.ts";
import { createScene, paints, swatch } from "./art.ts";
import { bots } from "./bot.ts";
import { game, inResult, type Move, predict, roundTicks, slots, tally, type View } from "./game.ts";
import { createSteer } from "./steer.ts";

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Paint the Quay requires ${selector}`);
  return element;
}
/** Write text only when it changes, so a screen reader hears each message once. */
function setText(element: Element, text: string) {
  if (element.textContent !== text) element.textContent = text;
}

const canvas = required<HTMLCanvasElement>("#quay");
const status = required("#status");
const time = required("#time");
const where = required("#where");
const result = required<HTMLElement>("#result");
const guide = required<HTMLDialogElement>("dialog");
required<HTMLButtonElement>("#help").onclick = () => guide.showModal();

/** Add one line for a slot: its colour, pattern and number, then a name and a score. */
function scoreLine(list: Element, slot: number) {
  const line = document.createElement("li");
  const icon = document.createElement("canvas");
  icon.width = icon.height = 56;
  icon.role = "img";
  icon.ariaLabel = `Painter ${slot + 1}, ${paints[slot]?.name}`;
  swatch(icon, slot);
  const name = document.createElement("span");
  name.className = "name";
  name.dir = "auto";
  const score = document.createElement("b");
  line.append(icon, name, score);
  list.append(line);
  return { line, name, score };
}
const scoreList = required("#scores");
const lines = Array.from({ length: slots }, (_, slot) => scoreLine(scoreList, slot));

/** The lobby passes the whole frame. An open roster adds the time left for new players to join. */
type Frame = Snapshot<View> & { rosterV1?: number };
let latest: Frame | undefined;
let shownResult: string | undefined;
const still = matchMedia("(prefers-reduced-motion: reduce)");
const scene = createScene(canvas, game.tickMs);
const display = createPredictor<View, Move>({ tickMs: game.tickMs, predict });
const movement = bindMovement({
  up: required("#up"),
  down: required("#down"),
  left: required("#left"),
  right: required("#right"),
});
const steer = createSteer();

/** The name that a player gave. A line of a player who left never gets the name of the next one in that seat. */
const givenName = (slot: number) =>
  latest?.state.result.some(line => line.slot === slot && line.gone) ? undefined : latest?.names?.[slot];
const nameOf = (slot: number, you: number) =>
  slot === you ? "You" : (givenName(slot) ?? paints[slot]?.name ?? "");
/** Isolate a given name in a sentence, so a right-to-left one cannot reorder the text around it. */
const inText = (slot: number, you: number) =>
  slot !== you && givenName(slot) ? `\u2068${givenName(slot)}\u2069` : nameOf(slot, you);

const seconds = (ticks: number) => Math.ceil((ticks * game.tickMs) / 1000);

function verdict(view: View, you: number) {
  const winners = view.result.filter(({ place, score }) => place === 1 && score);
  if (!winners.length) return "Nobody painted a tile.";
  // Many long names would push the controls off a phone. The table lists every winner.
  if (winners.length > 2 && winners.some(({ slot }) => givenName(slot)))
    return `${winners.length} players share the win!`;
  const names = winners.map(({ slot }) => inText(slot, you));
  if (names.length > 1) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)} share the win!`;
  return winners[0]?.slot === you ? "You win!" : `${names[0]} wins!`;
}

/** The slot that a result may call "You", or -1 for a player who came after the round. */
const resultSlot = (view: View, slot: number) => (inResult(view, slot) ? slot : -1);

function message({ state, slot, rosterV1 }: Frame) {
  if (state.rest) {
    const you = resultSlot(state, slot);
    const next = you < 0 ? ` You play as ${paints[slot]?.name} in the next round.` : "";
    return `Round ${state.round} is over. ${verdict(state, you)}${next}`;
  }
  const alone = state.players.filter(player => player.active).length < 2;
  // Only the player who made the room has the invite.
  const invite = slot === 0 && rosterV1 ? " Open Room at the top right to invite friends." : "";
  if (alone && state.clock === roundTicks) return `You are alone, so the clock waits.${invite}`;
  if (seconds(state.clock) <= 10) return "Ten seconds left!";
  if (alone) return `You are alone, but this round still ends.${invite}`;
  // The first line also tells a screen reader that a round started.
  if (roundTicks - state.clock < 50) return `Round ${state.round}. You are ${paints[slot]?.name}. Paint!`;
  return "Paint the most tiles. A pot splashes nine at once.";
}

/** Describe the picture in words for a screen reader. This text changes often, so it does not interrupt. */
function describe({ state, slot }: Frame) {
  const me = state.players[slot];
  if (!me) return "";
  const steps = ({ x, y }: { x: number; y: number }) => Math.abs(x - me.x) + Math.abs(y - me.y);
  const [pot] = [...state.pots].sort((a, b) => steps(a) - steps(b));
  const way = pot && [
    pot.x === me.x ? "" : `${Math.abs(pot.x - me.x)} ${pot.x > me.x ? "right" : "left"}`,
    pot.y === me.y ? "" : `${Math.abs(pot.y - me.y)} ${pot.y > me.y ? "down" : "up"}`,
  ];
  return `You are ${paints[slot]?.name} at column ${me.x + 1}, row ${me.y + 1}. The nearest paint pot is ${way?.filter(Boolean).join(" and ") || "here"}.`;
}

function showResult({ state, slot }: Frame) {
  result.hidden = !state.rest;
  if (!state.rest) {
    shownResult = undefined;
    document.body.classList.remove("long");
    return;
  }
  setText(required("#next"), `Next round in ${seconds(state.rest)} s`);
  const you = resultSlot(state, slot);
  // A player who leaves changes the names, so compare them and not only the round.
  const names = JSON.stringify([state.round, ...state.result.map(line => nameOf(line.slot, you))]);
  if (shownResult === names) return;
  shownResult = names;
  const text = verdict(state, you);
  setText(required("#winner"), text);
  // Two long names need smaller text, or they push the controls off a small phone.
  document.body.classList.toggle("long", text.includes("\u2068") && text.length > 45);
  const table = required("#table");
  table.replaceChildren();
  const list = state.result;
  // Fill the left column first, so the places read from top to bottom.
  const rows = list.length > 4 ? Math.ceil(list.length / 2) : list.length;
  Object.assign((table as HTMLElement).style, {
    gridAutoFlow: "column",
    gridTemplateRows: `repeat(${rows}, auto)`,
    gridTemplateColumns: list.length > 4 ? "" : "minmax(0, 220px)",
    justifyContent: "center",
  });
  for (const { slot: painter, score: tiles, place } of list) {
    const { line, name, score } = scoreLine(table, painter);
    line.prepend(`${place}.`);
    line.classList.toggle("you", painter === you);
    name.textContent = nameOf(painter, you);
    score.textContent = String(tiles);
  }
}

function show(frame: Frame) {
  const { state, slot } = frame;
  const scores = tally(state.owners);
  // During a result, the tiles of this seat can belong to the player before.
  const you = state.rest && scores[slot] ? resultSlot(state, slot) : slot;
  lines.forEach(({ line, name, score }, painter) => {
    const here = state.players[painter]?.active ?? false;
    line.hidden = !here && !scores[painter];
    line.classList.toggle("you", painter === you);
    line.classList.toggle("away", !here);
    setText(name, nameOf(painter, you) + (here ? "" : " (away)"));
    setText(score, String(scores[painter] ?? 0));
  });
  // Up to four lines leave space for the names of the rivals on an upright phone.
  scoreList.classList.toggle("few", lines.filter(({ line }) => !line.hidden).length <= 4);
  const left = seconds(state.clock);
  setText(required("#phase"), `Round ${state.round}`);
  setText(time, `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`);
  time.classList.toggle("soon", left <= 10);
  setText(status, message(frame));
  setText(where, describe(frame));
  showResult(frame);
}

const room = connect<View, Move>(
  frame => {
    latest = frame;
    const now = performance.now();
    display.receive(frame, now);
    show(frame);
    // One step for each tick. Read during a result too, so an old tap does not start the next round.
    const move = steer(movement.read());
    if (move && !frame.state.rest) display.input(room.send(move), move, now);
  },
  () => {
    // The lobby gives the reason and offers another room, so go back to an empty quay.
    latest = undefined;
    display.reset();
    movement.clear();
    result.hidden = true;
    shownResult = undefined;
    document.body.classList.remove("long");
    for (const { line } of lines) line.hidden = true;
    setText(time, "–");
    setText(where, "");
    setText(status, "You left the quay. Create a room or join your friends.");
  },
);
// The lobby offers the bots, so a painter can play a round alone.
room.practice(bots);
for (const { line } of lines) line.hidden = true;

observeCanvas(canvas, ({ width, height, ratio }) => {
  scene.resize(Math.round(width * ratio), Math.round(height * ratio));
});
function frame(now: number) {
  scene.draw(display.view(performance.now()), latest?.slot ?? -1, now, still.matches);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
