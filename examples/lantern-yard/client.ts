import { goalOf, roundTicks, startTicks, tickMs } from "./timing.ts";
import type { Snapshot } from "../../src/game.ts";
import { connect } from "../../src/client/connection.ts";
import { bindControls, bindMovement, bindReplay } from "../../src/client/ui.ts";
import { isolate, setSentence } from "../player-names.ts";
import { pressCounter } from "../press-counter.ts";
import type { Move, View } from "./game.ts";
import { createScene, type Pointer } from "./scene.ts";

function required<T>(node: T | null) {
  if (!node) throw new Error("Missing Lantern Yard interface");
  return node;
}
const find = <T extends Element = HTMLElement>(selector: string) =>
  required(document.querySelector<T>(selector));
/** Write text only when it changes, so a screen reader hears each message once. */
function setText(node: Element, text: string) {
  if (node.textContent !== text) node.textContent = text;
}
const status = find("#status");
const announcer = find("#announce");
/** Show a message in the header and read it aloud. */
function tell(text: string) {
  setSentence(status, text);
  setText(announcer, text);
}
const banner = find("#banner");
const [title, detail] = [find("#banner strong"), find("#banner span")];
const pointer = find("#pointer");
const names = ["Coral", "Jade"];
/** The name that the rival gave in a private room. A replay uses it too. */
let given: string | null | undefined;
/** The rival in a sentence. */
const rivalOf = (slot: number) => (given ? isolate(given) : names[1 - slot]);
const canvas = required(document.querySelector("canvas"));
const camera = required(document.querySelector<HTMLButtonElement>("#camera"));
const button = (key: string) => required(document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`));
const actions = [
  ["jump", "Space", 0],
  ["throw", "KeyF", 2],
] as const;
// One thumb cannot hold two arrows, so the touch pad also has corner buttons.
const corners = [
  ["up left", -1, -1],
  ["up right", 1, -1],
  ["down left", -1, 1],
  ["down right", 1, 1],
] as const;

const seconds = (ticks: number) => (ticks * tickMs) / 1000;
/** The best solo time in seconds. It lasts until the page closes. */
let best = Infinity;

/** The latest hit for the status line, and the tick until which it shows. */
let news = { text: "", until: 0 };
/** Describe the hits since the last snapshot. */
function hits(before: View | undefined, now: View, slot: number) {
  if (!before || before.round !== now.round) return "";
  const gained = now.scores.map((score, i) => score - (before.scores[i] ?? 0));
  if (!gained.some(Boolean)) return "";
  const [mine, theirs] = [gained[slot], gained[1 - slot]];
  const rival = rivalOf(slot);
  return now.solo
    ? `${goalOf(now) - (now.scores[slot] ?? 0)} lanterns to go.`
    : mine && theirs
      ? "You hit each other!"
      : mine
        ? `You hit ${rival}!`
        : `${rival} hit you! You are safe for a second.`;
}

function task(state: View, slot: number) {
  if (state.solo) return `Hit ${goalOf(state)} lanterns with a ball.`;
  if (!state.clock) return "Time is up. The next hit wins!";
  return `Hit ${rivalOf(slot)} with a ball. First to ${goalOf(state)} wins.`;
}

/** The phase that a screen reader heard last. */
let phase = "";
/** Read each phase and each hit aloud once. The banner counts every second, so it stays silent. */
function announce(state: View, slot: number, hit: string) {
  const { solo, startIn, clock, restIn, winner, round, scores } = state;
  // The first ticks do not know yet if a rival is here.
  if (startIn > startTicks - 5) return;
  const now = `${round} ${startIn ? "ready" : restIn ? "result" : clock ? "play" : "sudden"}`;
  const [mine, theirs] = [scores[slot] ?? 0, scores[1 - slot] ?? 0];
  if (now === phase) {
    if (hit) setText(announcer, solo ? hit : `${hit} You ${mine}, ${rivalOf(slot)} ${theirs}.`);
    return;
  }
  phase = now;
  const next = `Next round in ${Math.ceil(seconds(restIn))} seconds.`;
  const time = `${seconds(roundTicks - clock).toFixed(1)} seconds`;
  const record = best < Infinity ? ` Best time ${best.toFixed(1)} seconds.` : "";
  if (startIn) setText(announcer, `Get ready. ${task(state, slot)}`);
  else if (!restIn) setText(announcer, clock > roundTicks - 50 ? "Go!" : task(state, slot));
  else if (!solo)
    setText(
      announcer,
      `${winner === slot ? "You win" : `${rivalOf(slot)} wins`}. You ${mine}, ${rivalOf(slot)} ${theirs}. ${next}`,
    );
  else if (winner === null)
    setText(announcer, `Time is up. You hit ${mine} of ${goalOf(state)} lanterns.${record} ${next}`);
  else setText(announcer, `You hit all lanterns in ${time}.${record} ${next}`);
}

function message(state: View, slot: number) {
  if (state.restIn) {
    const score = `${state.scores[slot]} of ${goalOf(state)}`;
    if (state.solo) return state.winner === null ? `Time is up. You hit ${score}.` : "You hit all lanterns!";
    return `${state.winner === slot ? "You win" : `${rivalOf(slot)} wins`} the duel.`;
  }
  return state.startIn || state.tick >= news.until ? task(state, slot) : news.text;
}

function showBanner(state: View, slot: number) {
  const { solo, startIn, clock, restIn, winner } = state;
  const sudden = !clock && !restIn;
  banner.hidden = !startIn && !restIn && !sudden && clock < roundTicks - 20;
  banner.classList.toggle("low", sudden);
  if (banner.hidden) return;
  if (!restIn) {
    setText(title, startIn ? String(Math.ceil(seconds(startIn))) : sudden ? "Next hit wins" : "Go!");
    const aim = solo ? "Hit the lanterns on the crates" : `Hit ${rivalOf(slot)} before you get hit`;
    setSentence(detail, startIn ? aim : "");
    return;
  }
  const time = seconds(roundTicks - clock);
  const next = `Next round in ${Math.ceil(seconds(restIn))} s`;
  if (solo) {
    setText(title, winner === null ? "Time is up" : "All lanterns hit!");
    const result = winner === null ? `${state.scores[slot]} of ${goalOf(state)}` : `${time.toFixed(1)} s`;
    setText(detail, `${result}${best < Infinity ? ` · Best ${best.toFixed(1)} s` : ""} · ${next}`);
    return;
  }
  setSentence(title, winner === slot ? "You win!" : `${rivalOf(slot)} wins`);
  setText(detail, `${state.scores[slot]} to ${state.scores[1 - slot]} · ${next}`);
}

function show({ state, slot, connected }: Snapshot<View>) {
  setSentence(status, message(state, slot));
  const left = Math.ceil(seconds(state.clock));
  setText(find("#time"), `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`);
  find("#time").classList.toggle("late", left <= 10);
  for (const [i, id] of ["coral", "jade"].entries()) {
    const score = state.scores[i] ?? 0;
    const name = i === slot ? `${names[i]} · You` : rivalOf(slot) + (connected[i] ? "" : " · Away");
    setSentence(find(`#${id}`), name);
    const line = find(`#${id}-line`);
    line.classList.toggle("away", state.solo && i !== slot);
    setText(find(`#${id}-score`), state.solo && i !== slot ? "" : `${score} of ${goalOf(state)}`);
    const goal = state.solo && i !== slot ? 0 : goalOf(state);
    const pips = line.querySelector(".pips");
    if (!pips) continue;
    while (pips.childElementCount < goal) pips.append(document.createElement("i"));
    [...pips.children].forEach((pip, at) => {
      pip.toggleAttribute("hidden", at >= goal);
      pip.classList.toggle("on", at < score);
    });
  }
  showBanner(state, slot);
}

function showPointer(place: Pointer | undefined) {
  pointer.hidden = !place;
  if (!place) return;
  pointer.style.transform = `translate(${place.x.toFixed(1)}px, ${place.y.toFixed(1)}px)`;
  find<SVGElement>("#pointer svg").style.transform = `rotate(${place.angle.toFixed(3)}rad)`;
  setText(find("#metres"), place.metres === undefined ? "" : `${Math.round(place.metres)} m`);
}

function start() {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  /** The parts of the screen under the touch buttons, or 0 without them. */
  function controls() {
    const [pad, acts] = [find("#pad").getBoundingClientRect(), find("#acts").getBoundingClientRect()];
    if (!pad.height) return { left: 0, right: 0, bottom: 0 };
    return {
      left: pad.right,
      right: innerWidth - acts.left,
      bottom: innerHeight - Math.min(pad.top, acts.top),
    };
  }
  const yard = createScene(canvas, {
    calm: () => motion.matches,
    point: place => showPointer(latest && place),
    margins: () => ({
      top: find("header").getBoundingClientRect().bottom,
      ...controls(),
    }),
  });
  camera.onclick = () => {
    camera.textContent = yard.toggle() ? "Side view" : "Overhead";
    camera.blur();
  };
  const movement = bindMovement({
    up: button("up"),
    down: button("down"),
    left: button("left"),
    right: button("right"),
  });
  const held = new Set<string>();
  const pressed = new Set<string>();
  const clearTaps = () => pressed.clear();
  // Keep tap IDs in later movement packets until the server handles the first packet.
  // A held button requests a fresh action each tick. The rules enforce the cooldown.
  const presses = pressCounter();
  const pending = new Map<string, { id: number; seq: number }>();
  function send(ack: number) {
    for (const [key, value] of pending) if (value.seq <= ack) pending.delete(key);
    let { x, y } = movement.read();
    const active = new Set([...held, ...pressed]);
    pressed.clear();
    for (const [name, right, down] of corners) if (active.delete(name)) [x, y] = [right, down];
    // The rules know that a courier is here after its first command, so send an empty one before the start.
    const state = latest?.state;
    const hello = state && (state.startIn || (state.solo && latest?.connected.every(Boolean)));
    if (!x && !y && !active.size && !hello) return;
    // The rules accept eight directions, so turn a stick push to the nearest one.
    const angle = (Math.round((Math.atan2(y, x) * 4) / Math.PI) * Math.PI) / 4;
    const moving = x || y ? 1 : 0;
    const id = presses.next();
    const sent = room.send({
      x: Math.round(Math.cos(angle) * moving),
      z: Math.round(Math.sin(angle) * moving),
      jump: active.has("jump") ? id : (pending.get("jump")?.id ?? 0),
      throw: active.has("throw") ? id : (pending.get("throw")?.id ?? 0),
    });
    if (sent) for (const key of ["jump", "throw"]) if (active.has(key)) pending.set(key, { id, seq: sent });
  }
  const panel = find("#replay");
  let latest: Snapshot<View> | undefined;
  let reviewing = false;
  let unbind = bindActions();
  const replay = bindReplay<View>(panel, tickMs, frame => {
    const changed = reviewing !== !!frame;
    reviewing = !!frame;
    if (changed) {
      panel.classList.toggle("on", reviewing);
      document.body.classList.toggle("replay", reviewing);
      news = { text: "", until: 0 };
      if (reviewing) unbind();
      else unbind = bindActions();
      movement.clear();
      clearTaps();
      pending.clear();
      for (const button of document.querySelectorAll<HTMLButtonElement>("[data-key]"))
        button.disabled = reviewing;
    }
    const shown = frame ?? latest;
    if (!shown) return;
    show(shown);
    yard.update(shown, changed || reviewing);
  });
  let epoch: unknown;
  const room = connect<View, Move>(
    snapshot => {
      const { state, slot, ack } = snapshot;
      const name = snapshot.names?.[1 - slot];
      // The texts on the page can hold the name of the rival who left.
      if (name !== given) {
        news.until = 0;
        phase = "";
      }
      given = name;
      const hit = hits(latest?.state, state, slot);
      if (hit && !reviewing) news = { text: hit, until: state.tick + 45 };
      if (state.startIn) news.until = 0;
      // A replay can hide the live result, so keep the record here.
      if (state.solo && state.winner !== null) best = Math.min(best, seconds(roundTicks - state.clock));
      announce(state, slot, hit);
      latest = snapshot;
      replay.receive(snapshot);
      const current = "epoch" in snapshot && snapshot.epoch;
      if (epoch !== current) {
        // After a private room pauses, the old connection never answers. A reloaded page also needs the last press ID.
        pending.clear();
        presses.resume(state.press);
      }
      epoch = current;
      if (!state.tick) pending.clear();
      if (!replay.active) send(ack ?? 0);
    },
    reason => {
      latest = undefined;
      given = undefined;
      // The same page can join another private room.
      epoch = undefined;
      phase = "";
      news.until = 0;
      banner.hidden = pointer.hidden = true;
      replay.reset();
      // A new binding also ends a hold, so it cannot act in the next room.
      unbind();
      unbind = bindActions();
      clearTaps();
      movement.clear();
      tell(reason === "full" ? "Both places are taken." : "Disconnected. Reload to join again.");
    },
  );
  window.addEventListener("blur", clearTaps);
  document.addEventListener("visibilitychange", clearTaps);
  for (const type of ["keydown", "keyup"] as const)
    window.addEventListener(type, e => {
      if (e.key === "Meta") clearTaps();
    });
  function bindActions() {
    const all = [
      ...actions.map(([action, code, gamepad]) => ({ action, codes: [code], gamepad })),
      ...corners.map(([action]) => ({ action, codes: undefined, gamepad: undefined })),
    ];
    return bindControls(
      all.map(({ action, codes, gamepad }) => ({
        button: button(action),
        ...(codes && { codes, gamepad }),
        hold(down: boolean) {
          if (down && !reviewing) {
            held.add(action);
            pressed.add(action);
          } else held.delete(action);
        },
      })),
    );
  }
}
if (canvas.getContext("webgl2", { antialias: true })) start();
else tell("WebGL 2 is unavailable. Enable hardware acceleration or try another browser.");
