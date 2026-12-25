import { connect } from "../../src/client/connection.ts";
import { bindControls, bindMovement, bindReplay, observeCanvas } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { runners } from "./art.ts";
import { courseOf, finished, game, homeTicks, resultTicks, sparkTotal, type State } from "./game.ts";
import { courses } from "./levels.ts";
import type { Move } from "./motion.ts";
import { blend, createDisplay } from "./prediction.ts";
import { createScene } from "./scene.ts";

function required<T extends Element>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Lantern Leap requires ${selector}`);
  return node;
}
/** Write text only when it changes, so a screen reader hears each message once. */
function setText(node: Element, text: string) {
  if (node.textContent !== text) node.textContent = text;
}
const canvas = required<HTMLCanvasElement>("canvas");
const status = required("#status");
const banner = required<HTMLElement>("#banner");
const [small, title, detail] = [
  required("#banner small"),
  required("#banner strong"),
  required("#banner span"),
];
const left = required<HTMLElement>("#left-time");
const track = required("#track");
const names = ["The Causeway", "Mushroom Cliffs", "Lighthouse Rock"];

const clockText = (ticks: number) => {
  const seconds = (ticks * game.tickMs) / 1000;
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, "0")}`;
};
const falls = (count: number) => (count ? `${count} ${count === 1 ? "fall" : "falls"}` : "No falls");
/** The best time of a complete run in ticks. It lasts until the page closes. */
let best = Infinity;

type Frame = Snapshot<State>;
const homeSeconds = (homeTicks * game.tickMs) / 1000;
function message({ state, slot }: Frame) {
  const me = state.players[slot];
  if (state.over) return finished(state) ? "Every lantern is lit!" : "The great lantern is lit!";
  if (!me || me.wait) return "Oops! Back to the last lantern.";
  if (me.home) return state.left ? `You made it. Your partner has ${homeSeconds} seconds.` : "You made it.";
  if (state.left) return "Your partner waits. Reach the great lantern in time.";
  return courseOf(state).hints.findLast(({ x }) => x <= me.x + 24)?.text ?? "";
}

function showBanner({ state }: Frame) {
  const { level, over, clock } = state;
  banner.hidden = !over && clock > 36;
  banner.classList.toggle("result", !!over);
  if (banner.hidden) return;
  if (!over) {
    setText(small, `Level ${level + 1} of ${courses.length}`);
    setText(title, names[level] ?? "");
    setText(detail, "");
    return;
  }
  const last = finished(state);
  const total = state.players.reduce((sum, player) => sum + player.falls, 0);
  setText(small, last ? "You lit the coast" : `${names[level]} complete`);
  setText(
    title,
    last ? clockText(state.time) : `${state.sparks.length} of ${courseOf(state).sparks.length} sparks`,
  );
  if (last) best = Math.min(best, state.time);
  const facts = last
    ? [
        `${state.saved + state.sparks.length} of ${sparkTotal} sparks`,
        falls(total),
        `Best ${clockText(best)}`,
      ]
    : [clockText(clock), falls(total)];
  const go = over < resultTicks ? "" : last ? "Jump to play again" : "Jump to go on";
  setText(detail, `${facts.join(" · ")}\n${go}`);
}

const dots = runners.map(({ name }, slot) => {
  const dot = document.createElement("b");
  dot.className = `runner-${slot}`;
  dot.title = name;
  return dot;
});
let tracked = -1;
/** A line shows the whole level with its lanterns and both runners. */
function showTrack({ state, slot, connected }: Frame) {
  const course = courseOf(state);
  const part = (x: number) => `${((x / course.width) * 100).toFixed(1)}%`;
  if (tracked !== state.level) {
    tracked = state.level;
    track.replaceChildren(
      ...course.lanterns.map(({ x }) => {
        const mark = document.createElement("i");
        mark.style.left = part(x);
        return mark;
      }),
      ...dots,
    );
  }
  [...track.querySelectorAll("i")].forEach((mark, i, marks) => {
    mark.classList.toggle("lit", i === marks.length - 1 ? !!state.over : i < state.lit);
  });
  dots.forEach((dot, i) => {
    dot.hidden = !connected[i];
    dot.classList.toggle("own", i === slot);
    dot.style.left = part(state.players[i]?.x ?? 0);
  });
}

function show(frame: Frame) {
  const { state } = frame;
  setText(status, message(frame));
  setText(required("#sparks"), `${state.sparks.length}/${courseOf(state).sparks.length}`);
  setText(required("#time"), clockText(state.time));
  // The status line says it once for a screen reader, and this sign counts the seconds.
  left.hidden = !state.left;
  setText(left, `Level ends in ${Math.ceil((state.left * game.tickMs) / 1000)} s`);
  showTrack(frame);
  showBanner(frame);
}

const still = matchMedia("(prefers-reduced-motion: reduce)");
const scene = createScene(canvas);
const display = createDisplay();
const movement = bindMovement({
  up: required("#up"),
  down: required("#down"),
  left: required("#left"),
  right: required("#right"),
});
let latest: Frame | undefined;
let jump = false;

// The replay gives whole ticks, so blend them in the time between two of them.
let review: { from: State; to: State; at: number; gap: number } | undefined;
const panel = required<HTMLElement>("#replay");
const replay = bindReplay<State>(panel, game.tickMs, frame => {
  panel.classList.toggle("on", !!frame);
  document.body.classList.toggle("replay", !!frame);
  if (!frame) {
    if (review && latest) show(latest);
    review = undefined;
    return;
  }
  if (review?.to === frame.state) return;
  const now = performance.now();
  const gap = review ? Math.max(1, Math.min(now - review.at, 2 * game.tickMs)) : 1;
  review = { from: review?.to ?? frame.state, to: frame.state, at: now, gap };
  show(frame);
});

/** Send what the player holds now. A replay takes no input, so the runner stands still. */
function steer() {
  const { x } = movement.read();
  const side = Math.abs(x) < 0.35 ? 0 : x < 0 ? -1 : 1;
  const live = !replay.active;
  display.steer({ x: live ? side : 0, jump: live && jump }, room.send, performance.now());
}
bindControls([
  {
    button: required<HTMLButtonElement>("#jump"),
    codes: ["Space", "ArrowUp", "KeyW", "KeyZ"],
    gamepad: 0,
    hold(on) {
      jump = on;
      if (on && !replay.active) display.press();
      // Send at once, because a tap can end before the next picture.
      steer();
    },
  },
]);
// A hidden page draws no pictures, so do not wait for one. The bindings above have let go of everything.
for (const type of ["blur", "pagehide"]) addEventListener(type, steer);
document.addEventListener("visibilitychange", steer);

const room = connect<State, Move>(
  next => {
    latest = next;
    display.receive(next, performance.now());
    replay.receive(next);
    if (!replay.active) show(next);
    // The first command tells the room that this page is here. A hidden page also sends it.
    steer();
  },
  reason => {
    latest = undefined;
    display.reset();
    replay.reset();
    movement.clear();
    banner.hidden = left.hidden = true;
    setText(status, reason === "full" ? "Both places are taken." : "Disconnected. Reload to join again.");
  },
);

observeCanvas(canvas, ({ width, height, ratio }) => {
  const nav = required("nav");
  const footer = required("footer");
  const upright = height > width;
  scene.resize(width, height, ratio, {
    top: required("header").getBoundingClientRect().bottom + 6,
    // On a phone on its side the buttons stand in the corners, and the picture goes behind them.
    bottom: upright ? nav.clientHeight + 24 : footer.clientHeight ? footer.clientHeight + 14 : 0,
  });
});

function frame() {
  steer();
  const now = performance.now();
  const state = review
    ? blend(review.from, review.to, Math.min(1, (now - review.at) / review.gap))
    : display.view(now);
  if (state && latest) scene.draw(state, latest.slot, latest.connected, now, still.matches);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
