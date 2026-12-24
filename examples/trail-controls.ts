import { bindControls, bindMovement } from "../src/client/ui.ts";
import type { createFollowCamera } from "../src/client/follow3d.ts";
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
  const keys = new Map<string, string>([
    ["ShiftLeft", "sprint"],
    ["ShiftRight", "sprint"],
  ]);
  if (jump) keys.set("Space", "jump");
  const keyboard = new Map<string, string>();
  const buttons = new Set<string>();
  const taps = new Set<string>();
  function clear() {
    drag = undefined;
    movement.clear();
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
    (jump ? ["sprint", "jump"] : ["sprint"]).map(action => ({
      button: button(action),
      hold(down: boolean) {
        if (down) {
          buttons.add(action);
          taps.add(action);
        } else buttons.delete(action);
      },
    })),
  );
  let jumpId = 0;
  return {
    clear,
    read(jumpSeq = 0) {
      const { x, y: z } = movement.read();
      const active = new Set([...keyboard.values(), ...buttons, ...taps]);
      const press = taps.has("jump");
      taps.clear();
      if (!x && !z && !active.size) return;
      if (press) jumpId++;
      const c = Math.cos(follow.yaw),
        s = Math.sin(follow.yaw);
      return {
        press,
        command: {
          x: Math.round((x * c + z * s) * 100),
          z: Math.round((z * c - x * s) * 100),
          jump: press || jumpSeq > 0 ? jumpId : 0,
          sprint: active.has("sprint"),
        },
      };
    },
  };
}
