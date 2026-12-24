import { tickMs } from "./timing.ts";
import type { Snapshot } from "../../src/game.ts";
import { connect } from "../../src/client/connection.ts";
import { bindControls, bindMovement, bindReplay } from "../../src/client/ui.ts";
import type { Move, View } from "./game.ts";
import { createScene } from "./scene.ts";

function required<T>(node: T | null) {
  if (!node) throw new Error("Missing Lantern Yard interface");
  return node;
}
const status = required(document.querySelector("#status"));
const canvas = required(document.querySelector("canvas"));
const camera = required(document.querySelector<HTMLButtonElement>("#camera"));
const button = (key: string) => required(document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`));
const actions = [
  ["jump", "Space"],
  ["throw", "KeyF"],
] as const;
function start() {
  const yard = createScene(canvas);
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
  let sequence = 0;
  const pending = new Map<string, { id: number; seq: number }>();
  function send(ack: number) {
    for (const [key, value] of pending) if (value.seq <= ack) pending.delete(key);
    const { x, y } = movement.read();
    const active = new Set([...held, ...pressed]);
    pressed.clear();
    if (!x && !y && !active.size) return;
    // The rules accept eight directions, so turn a stick push to the nearest one.
    const angle = (Math.round((Math.atan2(y, x) * 4) / Math.PI) * Math.PI) / 4;
    const moving = x || y ? 1 : 0;
    const id = ++sequence;
    const sent = room.send({
      x: Math.round(Math.cos(angle) * moving),
      z: Math.round(Math.sin(angle) * moving),
      jump: active.has("jump") ? id : (pending.get("jump")?.id ?? 0),
      throw: active.has("throw") ? id : (pending.get("throw")?.id ?? 0),
    });
    if (sent) for (const key of ["jump", "throw"]) if (active.has(key)) pending.set(key, { id, seq: sent });
  }
  const panel = required(document.getElementById("replay"));
  let latest: Snapshot<View> | undefined;
  let reviewing = false;
  let unbind = bindActions();
  const replay = bindReplay<View>(panel, tickMs, frame => {
    const changed = reviewing !== !!frame;
    reviewing = !!frame;
    if (changed) {
      if (reviewing) unbind();
      else unbind = bindActions();
      movement.clear();
      clearTaps();
      pending.clear();
      for (const button of document.querySelectorAll<HTMLButtonElement>("[data-key]"))
        button.disabled = reviewing;
    }
    const shown = frame ?? latest;
    if (shown) yard.update(shown.state, shown.slot, changed || reviewing);
  });
  let previousRoster = "";
  const room = connect<View, Move>(
    snapshot => {
      const { state, slot, connected, ack } = snapshot;
      latest = snapshot;
      replay.receive(snapshot);
      if (!state.tick) pending.clear();
      if (!replay.active) send(ack ?? 0);
      const roster = slot + ":" + connected.join();
      if (previousRoster === roster) return;
      previousRoster = roster;

      for (const [i, id] of ["coral", "jade"].entries()) {
        required(document.getElementById(id)).textContent =
          (i ? "Jade" : "Coral") + (i === slot ? " · You" : connected[i] ? " · Here" : " · Away");
      }
      status.textContent = connected.every(Boolean)
        ? "Push the crates or throw a ball to your partner."
        : "Play solo or open another tab for a partner.";
    },
    reason => {
      latest = undefined;
      replay.reset();
      clearTaps();
      movement.clear();
      status.textContent =
        reason === "full" ? "Both places are taken." : "Disconnected. Reload to join again.";
    },
  );
  window.addEventListener("blur", clearTaps);
  document.addEventListener("visibilitychange", clearTaps);
  for (const type of ["keydown", "keyup"] as const)
    window.addEventListener(type, e => {
      if (e.key === "Meta") clearTaps();
    });
  function bindActions() {
    return bindControls(
      actions.map(([action, code]) => ({
        button: button(action),
        codes: [code],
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
else status.textContent = "WebGL 2 is unavailable. Enable hardware acceleration or try another browser.";
