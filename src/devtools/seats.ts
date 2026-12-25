// The seats page of `simwren dev`. It shows the game once for each seat, so one window and one screenshot
// hold every view. Each frame is an ordinary player. This page reads no game state.
// Deployed hosts never serve it.
import { frameScale, frameSizes, maxFrames, seatName, seatsNote } from "./model.ts";
import { element, onStatus } from "./overlay.ts";

interface Seat {
  readonly figure: HTMLElement;
  readonly box: HTMLElement;
  readonly note: HTMLElement;
  readonly frame: HTMLIFrameElement;
  /** Stop the wait for the first draw. */
  settle(): void;
  retries: number;
  retry?: ReturnType<typeof setTimeout>;
}

const style = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #12121f; color: #f1eee6; font: 15px/1.5 system-ui, sans-serif; }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 8px 12px; }
h1 { margin: 0; font-size: 1.1rem; }
p { margin: 0; color: #b9b4cc; }
p:empty { display: none; }
select, button { font: inherit; color: inherit; background: #2a2a44; border: 1px solid #8a86a3; border-radius: 6px; padding: 4px 8px; }
button { cursor: pointer; }
:focus-visible { outline: 2px solid #ffda76; outline-offset: 2px; }
main { display: grid; gap: 12px; padding: 0 12px 60px; }
figure { margin: 0; min-width: 0; }
figcaption { display: flex; flex-wrap: wrap; gap: 0 12px; margin-bottom: 4px; }
.note { color: #ffb3a8; }
.box { overflow: hidden; outline: 1px solid #34344f; }
.focused .box { outline: 3px solid #ffda76; }
.focused figcaption { color: #ffda76; }
iframe { display: block; opacity: 0; border: 0; transform-origin: 0 0; background: #fff; }
`;

/** Load the next frame after this time, even if the last one did not draw. */
const drawMs = 3000;
/** After a reload, a busy host can still hold the old connection of the frame. Try again for two seconds. */
const maxRetries = 4;
const retryMs = 500;

const wide = innerWidth >= 700;
const columns = element("select", { id: "columns" });
columns.append(new Option("1", "1", !wide, !wide), new Option("2", "2", wide, wide));
const size = element("select", { id: "size" });
size.append(new Option("Phone", "phone", !wide, !wide), new Option("Desktop", "desktop", wide, wide));
const restart = element("button", { type: "button" }, "Restart match");
const message = element("p", { role: "status" });
const labelled = (text: string, control: HTMLElement) => {
  const label = element("label", {}, `${text} `);
  label.append(control);
  return label;
};
const header = element("header");
header.append(
  element("h1", {}, "Every seat"),
  labelled("Columns", columns),
  labelled("Frame size", size),
  restart,
  message,
);
const main = element("main");
document.head.append(element("style", {}, style));
document.body.append(header, main);

/**
 * Two seats pages must not share the keys of their frames, or one could get the players of the other. The id is in
 * `sessionStorage` only while the page unloads, so it survives a reload and a duplicated tab does not copy it.
 */
const pageItem = "simwren-dev-seats";
let pageId = "";
const takeId = () => {
  pageId = sessionStorage.getItem(pageItem) ?? (pageId || Math.random().toString(36).slice(2));
  sessionStorage.removeItem(pageItem);
};
takeId();
addEventListener("pageshow", event => {
  if (event.persisted) takeId();
});
addEventListener("pagehide", () => sessionStorage.setItem(pageItem, pageId));

const seats: Seat[] = [];
let queue: Seat[] = [];
let loading = false;

/** Load one frame at a time, because several 3D views that start together can be slow. */
async function load() {
  if (loading) return;
  loading = true;
  for (let seat = queue.shift(); seat; seat = queue.shift()) {
    const { frame, note } = seat;
    clearTimeout(seat.retry);
    seat.retries = maxRetries;
    note.textContent = "Loading…";
    await new Promise<void>(resolve => {
      seat.settle = resolve;
      setTimeout(resolve, drawMs);
      frame.src = "/";
    });
  }
  loading = false;
}

let build = "";
let blocked = false;

/** Without the inline script, the host cannot give a frame its own player. Show no game until the next build. */
function block() {
  blocked = true;
  queue = [];
  for (const seat of seats) {
    clearTimeout(seat.retry);
    seat.frame.src = "about:blank";
    seat.note.textContent =
      "The game page did not run the seat script. Check that index.html loads and that its Content Security Policy allows inline scripts.";
    seat.settle();
  }
}

function addSeat(slot: number): Seat {
  const label = `Player ${slot + 1}`;
  const figure = element("figure");
  const caption = element("figcaption", {}, label);
  const note = element("span", { class: "note", role: "status" });
  const box = element("div", { class: "box" });
  // The name and the id of the page are the seat key.
  const frame = element("iframe", { name: seatName(slot), title: label, "data-page": pageId });
  // The script makes the frame visible before the game runs.
  frame.addEventListener("load", () => {
    if (frame.contentDocument?.URL !== "about:blank" && frame.style.opacity !== "1") block();
  });
  caption.append(note);
  box.append(frame);
  figure.append(caption, box);
  main.append(figure);
  return { figure, box, note, frame, settle() {}, retries: maxRetries };
}

/** Show the whole frame in its column and in the window. The game still gets the full frame size. */
function layout() {
  const { width, height } = frameSizes[size.value === "phone" ? "phone" : "desktop"];
  main.style.gridTemplateColumns = `repeat(${columns.value}, minmax(0, 1fr))`;
  const [first] = seats;
  if (!first) return;
  const caption = first.box.offsetTop - first.figure.offsetTop;
  const scale = frameScale(
    { width, height },
    { width: first.figure.clientWidth, height: innerHeight - header.offsetHeight - caption - 12 },
  );
  for (const { box, frame } of seats) {
    box.style.width = `${width * scale}px`;
    box.style.height = `${height * scale}px`;
    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    frame.style.transform = `scale(${scale})`;
  }
}

function showFocus() {
  for (const { figure, frame } of seats)
    figure.classList.toggle("focused", document.hasFocus() && document.activeElement === frame);
}

onStatus(({ slots, boot, generation }) => {
  const count = Math.min(slots ?? 0, maxFrames);
  message.textContent = seatsNote(slots);
  const current = `${boot} ${generation}`;
  if (blocked && current !== build) {
    blocked = false;
    queue = [...seats];
  }
  build = current;
  // The other frames reload themselves, so they keep their players.
  for (const seat of seats.splice(count)) {
    seat.figure.remove();
    seat.settle();
    queue = queue.filter(other => other !== seat);
  }
  while (seats.length < count) {
    const seat = addSeat(seats.length);
    seats.push(seat);
    queue.push(seat);
  }
  layout();
  void load();
});

// Each join starts a new match, so the match after the last join is fresh for every player.
restart.addEventListener("click", () => {
  queue = [...seats];
  void load();
});
addEventListener("message", event => {
  const seat = seats.find(({ frame }) => frame.contentWindow === event.source);
  if (!seat || event.origin !== location.origin) return;
  const state = (event.data as { simwrenSeat?: unknown } | null)?.simwrenSeat;
  if (state === "focus") return showFocus();
  if (state !== "drawn" && state !== "full") return;
  if (state === "full" && seat.retries > 0) {
    seat.retries--;
    seat.note.textContent = "Loading…";
    seat.retry = setTimeout(() => {
      seat.frame.src = "/";
    }, retryMs);
    return;
  }
  if (state === "drawn") seat.retries = maxRetries;
  seat.note.textContent = state === "full" ? "Room full: close the other tab, then restart the match." : "";
  seat.settle();
});
for (const control of [columns, size]) control.addEventListener("change", layout);
for (const type of ["focus", "blur", "resize"])
  addEventListener(type, type === "resize" ? layout : showFocus);
