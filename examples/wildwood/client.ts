import { connect } from "../../src/client/connection.ts";
import { bindControls } from "../../src/client/ui.ts";
import type { Snapshot } from "../../src/game.ts";
import { gems, type Move, type State } from "./game.ts";
import { createDisplay } from "./prediction.ts";
import { createScene } from "./scene.ts";

function required<T>(node: T | null) {
  if (!node) throw new Error("Missing Wildwood interface");
  return node;
}
const status = required(document.querySelector("#status"));
const canvas = required(document.querySelector("canvas"));
const score = required(document.querySelector("#score"));
required(document.querySelector("#total")).textContent = String(gems.length);

async function start() {
  const { follow, draw } = await createScene(canvas);
  let drag: { id: number; x: number; y: number } | undefined;
  canvas.onpointerdown = e => {
    if (drag) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  canvas.onlostpointercapture = e => {
    if (drag?.id === e.pointerId) drag = undefined;
  };
  canvas.onpointermove = e => {
    if (!drag || drag.id !== e.pointerId) return;
    follow.orbit((drag.x - e.clientX) * 0.006, (e.clientY - drag.y) * 0.006);
    drag.x = e.clientX;
    drag.y = e.clientY;
  };
  canvas.onwheel = e => {
    e.preventDefault();
    follow.zoom(Math.sign(e.deltaY) * 0.5);
  };
  required(document.getElementById("out")).onclick = () => follow.zoom(1);
  required(document.getElementById("in")).onclick = () => follow.zoom(-1);
  const keys = new Map<string, string>([
    ["KeyW", "up"],
    ["KeyS", "down"],
    ["KeyA", "left"],
    ["KeyD", "right"],
    ["ArrowUp", "up"],
    ["ArrowDown", "down"],
    ["ArrowLeft", "left"],
    ["ArrowRight", "right"],
    ["Space", "jump"],
    ["ShiftLeft", "sprint"],
    ["ShiftRight", "sprint"],
  ]);
  const keyboard = new Map<string, string>();
  const buttons = new Set<string>();
  const taps = new Set<string>();
  function clear() {
    keyboard.clear();
    buttons.clear();
    taps.clear();
  }
  window.addEventListener("blur", clear);
  document.addEventListener("visibilitychange", clear);
  window.addEventListener("keydown", e => {
    if (e.key === "Meta") clear();
    const action = keys.get(e.code);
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
    taps.add(action);
  });
  window.addEventListener("keyup", e => {
    if (e.key === "Meta") clear();
    keyboard.delete(e.code);
  });
  bindControls(
    Array.from(document.querySelectorAll<HTMLButtonElement>("[data-key]"), button => {
      const action = required(button.dataset.key ?? null);
      return {
        button,
        hold(down: boolean) {
          if (down) {
            buttons.add(action);
            taps.add(action);
          } else buttons.delete(action);
        },
      };
    }),
  );
  const display = createDisplay();
  let snapshot: Snapshot<State> | undefined;
  function frame() {
    if (snapshot) draw(display.view(performance.now()) ?? snapshot.state, snapshot.slot, snapshot.connected);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  let jumpId = 0;
  let jumpSeq = 0;
  const room = connect<State, Move>(
    next => {
      const now = performance.now();
      display.receive(next, now);
      snapshot = next;
      const { state, connected, ack, tick } = next;
      const count = state.collected.filter(Boolean).length;
      if (score.textContent !== String(count)) score.textContent = String(count);
      const message = state.won
        ? "All gems found! New trail in " + Math.ceil(state.resetIn / 25) + "s"
        : state.collected.slice(0, 4).every(Boolean)
          ? "Jump the gap for the last gem"
          : connected.every(Boolean)
            ? "Collect the gems together"
            : "Find all five gems · Solo";
      if (status.textContent !== message) status.textContent = message;
      if (!tick || jumpSeq <= (ack ?? 0)) jumpSeq = 0;
      const held = new Set([...keyboard.values(), ...buttons]);
      if (!held.size && !taps.size) return;
      const press = taps.has("jump");
      if (press) jumpId++;
      const active = new Set([...held, ...taps]);
      taps.clear();
      function axis(pos: string, neg: string) {
        const source = held.has(pos) || held.has(neg) ? held : active;
        return Number(source.has(pos)) - Number(source.has(neg));
      }
      const x = axis("right", "left"),
        z = axis("down", "up");
      const scale = 100 / Math.max(1, Math.hypot(x, z));
      const c = Math.cos(follow.yaw),
        s = Math.sin(follow.yaw);
      const command = {
        x: Math.round((x * c + z * s) * scale),
        z: Math.round((z * c - x * s) * scale),
        jump: press || jumpSeq > 0 ? jumpId : 0,
        sprint: active.has("sprint"),
      };
      const sent = room.send(command);
      display.input(sent, command, now);
      if (sent && press) jumpSeq = sent;
    },
    reason => {
      display.reset();
      clear();
      status.textContent =
        reason === "full" ? "Both places are taken." : "Disconnected. Reload to join again.";
    },
  );
}
if (canvas.getContext("webgl2", { antialias: true }))
  start().catch(error => {
    console.error(error);
    status.textContent = "Could not load the forest. Reload to try again.";
  });
else status.textContent = "Wildwood requires WebGL 2.";
