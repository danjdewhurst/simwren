import { connect } from "../../src/client/connection.ts";
import { bindLook, bindMovement, bindReplay } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { isolate, setSentence } from "../player-names.ts";
import { game, goal, type Move, type State } from "./game.ts";
import { blend, createDisplay } from "./prediction.ts";
import { createScene, type Pointer } from "./scene.ts";

function required<T extends Element>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Harbour Run requires ${selector}`);
  return node;
}
/** Write text only when it changes, so a screen reader hears each message once. */
function setText(node: Element, text: string) {
  if (node.textContent !== text) node.textContent = text;
}
const canvas = required<HTMLCanvasElement>("canvas");
const status = required("#status");
const pointer = required<HTMLElement>("#pointer");
const arrow = required<SVGElement>("#pointer svg");
const banner = required<HTMLElement>("#banner");
const [title, detail] = [required("#banner strong"), required("#banner span")];
const lines = [...document.querySelectorAll("#scores p")].map(line => ({
  line,
  name: line.querySelector("span") as Element,
  pips: [...line.querySelectorAll("i")],
}));
const seconds = (ticks: number) => (ticks * game.tickMs) / 1000;

/** The best solo time in seconds. It lasts until the page closes. */
let best = Infinity;

/** The name that the rival gave in a private room. A replay uses it too. */
let given: string | null | undefined;
/** The rival at the start of a sentence. */
const rival = () => (given ? isolate(given) : "Your rival");

function message({ state, slot, connected }: Snapshot<State>) {
  if (state.winner !== null) return state.winner === slot ? "You win the race!" : `${rival()} wins the race.`;
  if (state.startIn) return "Get ready. Sail to the lit buoy.";
  const number = state.scores.reduce((sum, score) => sum + score, 1);
  const solo = connected.every(Boolean) ? "" : " · Solo";
  return `Buoy ${number} is lit. First to ${goal} wins${solo}`;
}

function showBanner({ state, slot, connected }: Snapshot<State>) {
  const won = state.winner !== null;
  banner.hidden = !won && !state.startIn && state.clock > 16;
  if (banner.hidden) return;
  if (!won) {
    setText(title, state.startIn ? "Ready…" : "Go!");
    setText(detail, "");
    return;
  }
  const time = seconds(state.clock);
  const solo = !connected.every(Boolean);
  if (solo) best = Math.min(best, time);
  setSentence(title, state.winner === slot ? (solo ? "Finished!" : "You win!") : `${rival()} wins`);
  const record = solo ? ` · Best ${best.toFixed(1)} s` : "";
  setText(detail, `${time.toFixed(1)} s${record} · Next race in ${Math.ceil(seconds(state.resetIn))} s`);
}

function show(frame: Snapshot<State>) {
  const { state, slot, connected } = frame;
  setSentence(status, message(frame));
  setText(required("#time"), `${seconds(state.clock).toFixed(1)} s`);
  lines.forEach(({ line, name, pips }, i) => {
    const score = state.scores[i] ?? 0;
    const label = i === slot ? "You" : connected[i] ? (given ?? "Rival") : "Away";
    setText(name, label);
    line.ariaLabel = `${label === given ? isolate(label) : label}: ${score} of ${goal}`;
    pips.forEach((pip, at) => {
      pip.classList.toggle("on", at < score);
    });
  });
  showBanner(frame);
}

function showPointer(place: Pointer | undefined) {
  pointer.hidden = !place;
  if (!place) return;
  pointer.style.transform = `translate(${place.x.toFixed(1)}px, ${place.y.toFixed(1)}px)`;
  arrow.style.transform = `rotate(${place.angle.toFixed(3)}rad)`;
  setText(required("#metres"), `${Math.round(place.metres)} m`);
}

function start() {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const scene = createScene(canvas, () => motion.matches);
  const look = bindLook(canvas, scene);
  const movement = bindMovement({
    up: required("#up"),
    down: required("#down"),
    left: required("#left"),
    right: required("#right"),
  });
  const display = createDisplay();
  let latest: Snapshot<State> | undefined;

  // The replay gives whole ticks, so blend them in the time between two of them.
  let review: { from: State; to: State; at: number; gap: number } | undefined;
  const panel = required<HTMLElement>("#replay");
  const replay = bindReplay<State>(panel, game.tickMs, frame => {
    panel.classList.toggle("on", !!frame);
    document.body.classList.toggle("replay", !!frame);
    if (!!frame !== !!review) movement.clear();
    if (!frame) {
      if (review && latest) show(latest);
      review = undefined;
      return;
    }
    if (review?.to === frame.state) return;
    const now = performance.now();
    const gap = review ? Math.min(now - review.at, 2 * game.tickMs) : 1;
    review = { from: review?.to ?? frame.state, to: frame.state, at: now, gap };
    show(frame);
  });

  let last = 0;
  function frame(time: number) {
    look.update((time - last) / 1000);
    last = time;
    const now = performance.now();
    const state = review
      ? blend(review.from, review.to, Math.min(1, (now - review.at) / review.gap))
      : display.view(now);
    if (state && latest) showPointer(scene.draw(state, latest.slot));
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // A diagonal has a length of 1, so both of its axes are 0.71. A boat steers at full throttle.
  const percent = (axis: number) => Math.round(Math.max(-1, Math.min(1, axis * Math.SQRT2)) * 100) || 0;
  const room = connect<State, Move>(
    next => {
      const now = performance.now();
      latest = next;
      given = next.names?.[1 - next.slot];
      display.receive(next, now);
      replay.receive(next);
      if (replay.active) return;
      show(next);
      const { x, y } = movement.read();
      display.steer({ throttle: Math.max(0, percent(-y)), steer: percent(x) }, room.send, now);
    },
    reason => {
      latest = undefined;
      given = undefined;
      display.reset();
      replay.reset();
      movement.clear();
      look.clear();
      pointer.hidden = banner.hidden = true;
      setText(status, reason === "full" ? "Both places are taken." : "Disconnected. Reload to join again.");
    },
  );
}
if (canvas.getContext("webgl2", { antialias: true })) start();
else status.textContent = "Harbour Run requires WebGL 2.";
