import { connect } from "../../src/client/connection.ts";
import { bindControls, observeCanvas, scoreboard } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { createWindow, doodles } from "./art.ts";
// Import only types from the rules. Their module holds the word list, and the host does not serve it.
import type { Guess, Move, View } from "./game.ts";
import { encode, isFull, needed, type Point, type Stroke, slots, tickMs } from "./ink.ts";
import { createOutbox } from "./outbox.ts";
import { bindPen } from "./pen.ts";

function required<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Foggy Pane requires ${selector}`);
  return element;
}
/** Write text only when it changes, so a screen reader hears each message once. */
function setText(element: Element, text: string) {
  if (element.textContent !== text) element.textContent = text;
}

const canvas = required<HTMLCanvasElement>("#pane");
const word = required("#word");
const time = required("#time");
const card = required("#card");
const heading = required("#heading");
const detail = required("#detail");
const standings = required("#standings");
const start = required<HTMLButtonElement>("#start");
const tools = required("#tools");
const brush = required<HTMLButtonElement>("#brush");
const undo = required<HTMLButtonElement>("#undo");
const breathe = required<HTMLButtonElement>("#breathe");
const form = required<HTMLFormElement>("form#answer");
const field = required<HTMLInputElement>("#guess");
const submit = required<HTMLButtonElement>("#answer button");
const list = required("#log");
const scores = required("#scores");
const status = required("#status");
const guide = required<HTMLDialogElement>("dialog");
required<HTMLButtonElement>("#help").onclick = () => guide.showModal();

/** The lobby passes the whole frame. An open roster adds the time left for new players to join. */
type Frame = Snapshot<View> & { rosterV1?: number; epoch?: number };
let latest: Frame | undefined;
let strokes: readonly Stroke[] = [];
let picture = doodles;
let wide = false;
const still = matchMedia("(prefers-reduced-motion: reduce)");
const pane = createWindow(canvas);
const showScores = scoreboard(scores, status);

const drawing = () => latest?.state.phase === "draw" && latest.state.drawer === latest.slot;
const guessing = ({ state, slot }: Frame) =>
  state.phase === "draw" && state.drawer !== slot && !state.found[slot];
const nameOf = (slot: number) => latest?.names?.[slot] ?? `Player ${slot + 1}`;
/** Isolate a name in a sentence, so a right-to-left one cannot reorder the text around it. */
const inText = (slot: number) => (slot === latest?.slot ? "You" : `\u2068${nameOf(slot)}\u2069`);
const isStroke = (entity: Stroke | Guess): entity is Stroke => "points" in entity;
const seconds = (ticks: number) => Math.ceil((ticks * tickMs) / 1000);

const outbox = createOutbox(command => room.send(command));
const show = () => {
  const { phase } = latest?.state ?? {};
  picture = !phase || phase === "lobby" ? doodles : outbox.preview(strokes);
};
const endLine = bindPen(canvas, drawing, (point: Point, more) => {
  outbox.add({ line: encode([point]), wide, more });
  show();
  sayFull();
});

function sayFull() {
  if (latest && drawing() && isFull(picture)) showStatus(latest);
}
function useTool(tool: "undo" | "clear") {
  if (!drawing()) return;
  endLine();
  outbox.add(tool);
  show();
}
bindControls([
  { button: undo, key: "z", run: () => useTool("undo") },
  { button: breathe, key: "c", run: () => useTool("clear") },
  {
    button: brush,
    key: "b",
    run() {
      endLine();
      wide = !wide;
      brush.ariaPressed = String(wide);
    },
  },
  { button: start, run: () => room.send("start") },
]);
form.onsubmit = event => {
  event.preventDefault();
  // Match the text that the rules accept: no control or invisible characters, and at least one letter.
  const guess = field.value.replace(/\p{C}/gu, "").trim();
  if (!latest || !guessing(latest) || !/\p{L}/u.test(guess)) return;
  outbox.add({ guess });
  field.value = "";
};

function showWord({ state, slot }: Frame) {
  const live = state.phase === "draw" || state.phase === "reveal";
  const parts = live && !state.word ? state.letters : [];
  const key = JSON.stringify([state.phase, state.word, parts, state.drawer === slot]);
  if (word.dataset.key === key) return;
  word.dataset.key = key;
  word.replaceChildren();
  if (!live) return;
  const label = document.createElement("span");
  const answer = document.createElement("strong");
  label.textContent = state.phase === "reveal" ? "It was" : state.word ? "Draw" : "Guess";
  answer.textContent = state.word;
  word.append(label, " ", answer);
  if (state.word) return;
  for (const [i, length] of parts.entries()) {
    const part = document.createElement("i");
    part.ariaHidden = "true";
    part.append(...Array.from({ length }, () => document.createElement("s")));
    answer.append(part);
    if (i < parts.length - 1) answer.append(" ");
  }
  const count = document.createElement("small");
  count.textContent = `${parts.join(" + ")} letters`;
  answer.append(count);
}

function message({ state, slot, connected, rosterV1 }: Frame) {
  const here = connected.filter(Boolean).length;
  if (state.phase === "lobby" || state.phase === "final") {
    // Only the player who made the room has the invite.
    const invite = slot === 0 && rosterV1 ? " Open Room at the top right to invite friends." : "";
    if (here < needed) return `${here} of ${needed} players are here.${invite}`;
    return `${here} players are here. Anyone can start.${here < slots ? invite : ""}`;
  }
  if (state.phase === "reveal") {
    if (state.ending === "all") return "Everyone here found the word!";
    if (state.ending === "time") return "Time is up.";
    return "The drawer left, so this turn gives no points.";
  }
  if (state.drawer === slot) {
    if (isFull(picture)) return "The pane is full. Undo a line or breathe on the glass.";
    return "Draw with a finger, pen or mouse. No letters or numbers!";
  }
  if (state.away) return `${inText(state.drawer)} lost the connection. The turn ends soon.`;
  if (state.found[slot]) return "You found it! Wait for the others.";
  const own = state.entities.filter((entity): entity is Guess => !isStroke(entity) && entity.slot === slot);
  if (own.at(-1)?.kind === "close") return "So close! Check the spelling and the number of letters.";
  return `${inText(state.drawer)} draws. What is it?`;
}

const rowTag = ({ state, connected }: Frame, slot: number) => {
  if (!connected[slot]) return "away";
  if (state.phase === "reveal") return state.gains[slot] ? `+${state.gains[slot]}` : "";
  if (state.phase !== "draw") return "";
  if (slot === state.drawer) return "draws";
  return state.found[slot] ? "found" : "";
};
function showStatus(frame: Frame) {
  const { state, connected, slot, names } = frame;
  showScores({ slot, connected }, { scores: state.scores, names, message: message(frame) });
  for (const [i, row] of [...scores.children].entries()) {
    const here = connected[i] ?? false;
    (row as HTMLElement).hidden = !here && !state.scores[i];
    row.classList.toggle("you", i === slot);
    row.classList.toggle("away", !here);
    row.classList.toggle("turn", i === state.drawer);
    row.classList.toggle("found", !!state.found[i]);
    let tag = row.querySelector("small");
    if (!tag) {
      tag = document.createElement("small");
      row.append(tag);
    }
    setText(tag, rowTag(frame, i));
  }
}

function showCard({ state, connected, slot }: Frame) {
  const { phase, result, order } = state;
  card.dataset.phase = phase;
  card.hidden = phase === "draw";
  if (phase === "draw") return;
  const here = connected.filter(Boolean).length;
  start.hidden = phase === "reveal";
  start.disabled = here < needed;
  setText(start, phase === "final" ? "Play again" : "Start");
  standings.hidden = phase !== "final";
  if (phase === "lobby") {
    setText(heading, "Draw it in the fog");
    setText(detail, `Your friends guess the word. ${needed} to ${slots} players.`);
  } else if (phase === "reveal") {
    const next = order.find(other => connected[other]);
    const text =
      next === undefined || here < 2
        ? "Final scores next."
        : `${inText(next)} draw${next === slot ? "" : "s"} next.`;
    setText(heading, text);
    setText(detail, "");
  } else {
    const winners = result.filter(({ place }) => place === 1);
    const label = (line: (typeof result)[number]) => (line.gone ? "A player who left" : inText(line.slot));
    const [first] = winners;
    const own = winners.some(line => line.slot === slot && !line.gone);
    setText(
      heading,
      !first?.score
        ? "Nobody found a word"
        : winners.length > 1
          ? `${winners.map(label).join(" and ")} share the win!`
          : own
            ? "You win!"
            : `${label(first)} wins!`,
    );
    setText(detail, "");
    const key = JSON.stringify(result.map(line => [line.score, label(line)]));
    if (standings.dataset.key === key) return;
    standings.dataset.key = key;
    standings.replaceChildren(
      ...result.map(line => {
        const row = document.createElement("li");
        const place = document.createElement("span");
        const name = document.createElement("span");
        const score = document.createElement("strong");
        row.dataset.slot = String(line.slot);
        row.classList.toggle("you", line.slot === slot && !line.gone);
        place.textContent = `${line.place}.`;
        name.className = "name";
        name.dir = "auto";
        name.textContent = line.gone ? "A player who left" : line.slot === slot ? "You" : nameOf(line.slot);
        score.textContent = String(line.score);
        row.append(place, name, score);
        return row;
      }),
    );
  }
}

/** Keep the lines that are there, so a screen reader reads only the new ones. */
function showLog({ state, slot }: Frame) {
  const lines = state.entities.filter((entity): entity is Guess => !isStroke(entity));
  const ids = new Set(lines.map(({ id }) => id));
  for (const row of [...list.children]) if (!ids.has((row as HTMLElement).dataset.id ?? "")) row.remove();
  const known = new Set([...list.children].map(row => (row as HTMLElement).dataset.id));
  let added = false;
  for (const { id, slot: from, kind, text } of lines) {
    if (known.has(id)) continue;
    const row = document.createElement("li");
    const name = document.createElement("b");
    const said = document.createElement("span");
    row.dataset.id = id;
    row.dataset.slot = String(from);
    row.className = kind;
    name.dir = said.dir = "auto";
    name.textContent = from === slot ? "You" : nameOf(from);
    const verb = from === slot ? "are" : "is";
    said.textContent = kind === "miss" ? text : kind === "found" ? "found the word" : `${verb} very close`;
    row.append(name, " ", said);
    list.append(row);
    added = true;
  }
  if (added) list.scrollTop = list.scrollHeight;
}

let role = "";
function showControls(frame: Frame) {
  const { state, slot } = frame;
  const draws = drawing();
  const live = state.phase === "draw" || state.phase === "reveal";
  tools.hidden = !draws;
  form.hidden = draws || !live;
  list.hidden = !live;
  canvas.classList.toggle("open", draws);
  undo.disabled = breathe.disabled = !picture.length;
  const open = guessing(frame);
  // A read-only field keeps the focus, so a phone keeps its keyboard for the next word.
  field.readOnly = !open;
  submit.disabled = !open;
  const next = `${state.turn} ${open}`;
  if (next === role) return;
  role = next;
  field.placeholder = open ? "Your guess" : state.found[slot] ? "You found it!" : "Wait for the next word";
  if (!open) field.value = "";
  // On a phone the keyboard hides half the page, so only a tap may open it.
  else if (matchMedia("(pointer: fine)").matches && document.activeElement === document.body) field.focus();
}

const room = connect<View, Move>(
  frame => {
    const { state } = frame;
    if (latest?.state.turn !== state.turn || state.phase !== "draw") endLine();
    latest = frame;
    outbox.receive(frame);
    // An unchanged stroke is the same object as before, so an unchanged picture needs no new drawing.
    const next = state.entities.filter(isStroke);
    if (next.length !== strokes.length || next.some((stroke, i) => stroke !== strokes[i])) strokes = next;
    show();
    const left = seconds(state.clock);
    setText(time, left ? String(left) : "–");
    time.classList.toggle("soon", state.phase === "draw" && left <= 10);
    canvas.ariaLabel = state.phase === "draw" ? `Drawing by ${nameOf(state.drawer)}` : "A fogged-up window";
    showWord(frame);
    showStatus(frame);
    showCard(frame);
    showLog(frame);
    showControls(frame);
  },
  () => {
    // The lobby gives the reason and offers another room, so go back to a clean window.
    latest = undefined;
    outbox.clear();
    endLine();
    strokes = [];
    show();
    role = "";
    word.dataset.key = "";
    word.replaceChildren();
    list.replaceChildren();
    for (const row of scores.children) (row as HTMLElement).hidden = true;
    card.hidden = tools.hidden = form.hidden = list.hidden = true;
    canvas.classList.remove("open");
    setText(time, "–");
    setText(status, "Create a room or join your friends.");
  },
);

observeCanvas(canvas, ({ width, height, ratio }) => {
  pane.resize(Math.round(width * ratio), Math.round(height * ratio));
});
function frame(now: number) {
  pane.draw(picture, now, still.matches);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
