import { connect } from "../../src/client/connection.ts";
import { bindControls } from "../../src/client/ui.ts";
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
  const keyboard = new Map<string, string>();
  const buttons = new Set<string>();
  const pressed = new Set<string>();
  function clearKeys() {
    keyboard.clear();
    pressed.clear();
  }
  // Keep tap IDs in later movement packets until the server handles the first packet.
  // A held button requests a fresh action each tick. The rules enforce the cooldown.
  let sequence = 0;
  const pending = new Map<string, { id: number; seq: number }>();
  function send(ack: number) {
    for (const [key, value] of pending) if (value.seq <= ack) pending.delete(key);
    const active = new Set([...pressed, ...keyboard.values(), ...buttons]);
    pressed.clear();
    if (!active.size) return;
    const id = ++sequence;
    const sent = room.send({
      x: Number(active.has("right")) - Number(active.has("left")),
      z: Number(active.has("down")) - Number(active.has("up")),
      jump: active.has("jump") ? id : (pending.get("jump")?.id ?? 0),
      throw: active.has("throw") ? id : (pending.get("throw")?.id ?? 0),
    });
    if (sent) for (const key of ["jump", "throw"]) if (active.has(key)) pending.set(key, { id, seq: sent });
  }
  let previousRoster = "";
  const room = connect<View, Move>(
    ({ state, slot, connected, ack }) => {
      if (!state.tick) pending.clear();
      send(ack ?? 0);
      yard.update(state, slot);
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
      clearKeys();
      status.textContent =
        reason === "full" ? "Both places are taken." : "Disconnected. Reload to join again.";
    },
  );
  window.addEventListener("keydown", e => {
    if (e.key === "Meta") clearKeys();
    const action = controls.get(e.code);
    if (
      !action ||
      e.defaultPrevented ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.isComposing ||
      (e.target instanceof HTMLButtonElement && e.code === "Space")
    )
      return;
    e.preventDefault();
    if (e.repeat) return;
    keyboard.set(e.code, action);
    pressed.add(action);
  });
  window.addEventListener("keyup", e => {
    if (e.key === "Meta") clearKeys();
    keyboard.delete(e.code);
  });
  window.addEventListener("blur", clearKeys);
  document.addEventListener("visibilitychange", clearKeys);
  bindControls(
    Array.from(document.querySelectorAll<HTMLButtonElement>("[data-key]"), button => {
      const action = required(button.dataset.key ?? null);
      return {
        button,
        hold(down: boolean) {
          if (down) {
            buttons.add(action);
            pressed.add(action);
          } else buttons.delete(action);
        },
      };
    }),
  );
}
if (canvas.getContext("webgl2", { antialias: true })) start();
else status.textContent = "WebGL 2 is unavailable. Enable hardware acceleration or try another browser.";
