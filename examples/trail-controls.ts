import { bindControls, bindMovement } from "../src/client/ui.ts";
import type { createFollowCamera } from "../src/client/follow3d.ts";
import { pressCounter } from "./press-counter.ts";
function required<T>(node: T | null) {
  if (!node) throw new Error("Missing trail interface");
  return node;
}
export function trailControls(
  canvas: HTMLCanvasElement,
  follow: Pick<ReturnType<typeof createFollowCamera>, "yaw" | "orbit" | "zoom">,
  jump: boolean,
) {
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
  const button = (key: string) => required(document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`));
  const movement = bindMovement({
    up: button("up"),
    down: button("down"),
    left: button("left"),
    right: button("right"),
  });
  const held = new Set<string>();
  const taps = new Set<string>();
  function clear() {
    drag = undefined;
    movement.clear();
    // A new binding also forgets keys that are still down, so the next press counts.
    unbind();
    unbind = bindControls(actions);
    taps.clear();
  }
  window.addEventListener("blur", clear);
  document.addEventListener("visibilitychange", clear);
  for (const type of ["keydown", "keyup"] as const)
    window.addEventListener(type, e => {
      if (e.key === "Meta") clear();
    });
  const action = (name: string, codes: string[]) => ({
    button: button(name),
    codes,
    hold(down: boolean) {
      if (down) {
        held.add(name);
        taps.add(name);
      } else held.delete(name);
    },
  });
  const actions = [action("sprint", ["ShiftLeft", "ShiftRight"])];
  if (jump) actions.push(action("jump", ["Space"]));
  let unbind = bindControls(actions);
  const jumps = pressCounter();
  return {
    clear,
    resume: jumps.resume,
    read(jumpSeq = 0) {
      const { x, y: z } = movement.read();
      const active = new Set([...held, ...taps]);
      const press = taps.has("jump");
      taps.clear();
      if (!x && !z && !active.size) return;
      if (press) jumps.next();
      const c = Math.cos(follow.yaw),
        s = Math.sin(follow.yaw);
      return {
        press,
        command: {
          x: Math.round((x * c + z * s) * 100),
          z: Math.round((z * c - x * s) * 100),
          jump: press || jumpSeq > 0 ? jumps.last : 0,
          sprint: active.has("sprint"),
        },
      };
    },
  };
}
