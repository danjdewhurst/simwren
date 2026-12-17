import { connect } from "../../src/client/connection.ts";
import type { Move, View } from "./game.ts";
import { createScene } from "./scene.ts";

function required<T>(node: T | null) {
  if (!node) throw new Error("Missing Lantern Yard interface");
  return node;
}
const status = required(document.querySelector("#status"));
const canvas = required(document.querySelector("canvas"));
const camera = required(document.querySelector<HTMLButtonElement>("#camera"));
const controls = new Map<string, string>([
  ["KeyW", "up"],
  ["KeyS", "down"],
  ["KeyA", "left"],
  ["KeyD", "right"],
  ["ArrowUp", "up"],
  ["ArrowDown", "down"],
  ["ArrowLeft", "left"],
  ["ArrowRight", "right"],
  ["Space", "jump"],
  ["KeyF", "throw"],
]);
function start() {
  const yard = createScene(canvas);
  camera.onclick = () => {
    camera.textContent = yard.toggle() ? "Side view" : "Overhead";
    camera.blur();
  };
  const held = new Map<string | number, string>();
  // Preserve a short action tap if a direction replaces the command in the same tick.
  const pending = new Map<string, number>();
  let previousRoster = "";
  const room = connect<View, Move>(
    ({ state, slot, connected, ack }) => {
      for (const [action, seq] of pending) if (seq <= (ack ?? 0)) pending.delete(action);
      yard.update(state, slot);
      const roster = slot + ":" + connected.join();
      if (previousRoster === roster) return;
      previousRoster = roster;
      pending.clear();
      for (const [i, id] of ["coral", "jade"].entries()) {
        required(document.getElementById(id)).textContent =
          (i ? "Jade" : "Coral") + (i === slot ? " · You" : connected[i] ? " · Here" : " · Away");
      }
      status.textContent = connected.every(Boolean)
        ? "Push the crates or throw a ball to your partner."
        : "Play solo or open another tab for a partner.";
    },
    reason => {
      held.clear();
      status.textContent =
        reason === "full" ? "Both places are taken." : "Disconnected. Reload to join again.";
    },
  );
  function send() {
    const active = new Set(held.values());
    if (!active.size) return;
    const seq = room.send({
      x: Number(active.has("right")) - Number(active.has("left")),
      z: Number(active.has("down")) - Number(active.has("up")),
      jump: active.has("jump") || pending.has("jump"),
      throw: active.has("throw") || pending.has("throw"),
    });
    if (seq)
      for (const key of ["jump", "throw"]) if (active.has(key) && !pending.has(key)) pending.set(key, seq);
  }
  // A command covers one tick only. A lost connection never leaves a stuck direction.
  setInterval(send, 35);
  window.addEventListener("keydown", e => {
    const action = controls.get(e.code);
    if (
      !action ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      (e.target instanceof HTMLButtonElement && e.code === "Space")
    )
      return;
    e.preventDefault();
    if (e.repeat) return;
    held.set(e.code, action);
    send();
  });
  window.addEventListener("keyup", e => held.delete(e.code));
  window.addEventListener("blur", () => held.clear());
  document.addEventListener("visibilitychange", () => held.clear());
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-key]")) {
    const action = b.dataset.key;
    if (!action) continue;
    b.onpointerdown = e => {
      b.setPointerCapture(e.pointerId);
      held.set(e.pointerId, action);
      send();
    };
    b.onlostpointercapture = e => held.delete(e.pointerId);
    b.onclick = e => {
      if (e.detail === 0) {
        held.set("activate", action);
        send();
        held.delete("activate");
      }
    };
  }
}
if (canvas.getContext("webgl2", { antialias: true })) start();
else status.textContent = "WebGL 2 is unavailable. Enable hardware acceleration or try another browser.";
