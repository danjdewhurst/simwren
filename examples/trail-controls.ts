import { bindControls, bindLook, bindMovement } from "../src/client/ui.ts";
import type { createFollowCamera } from "../src/client/follow3d.ts";
import type { Snapshot } from "../src/game.ts";
import { pressCounter } from "./press-counter.ts";
function required<T>(node: T | null) {
  if (!node) throw new Error("Missing trail interface");
  return node;
}
/** A paused private match repeats its last state. Show every fox standing, so none runs or steps on the spot. */
export function standWhilePaused<S extends { players: { motion: string }[] }>(
  snapshot: Snapshot<S>,
  state: S,
): S {
  if (!("phase" in snapshot) || snapshot.phase === "playing") return state;
  return { ...state, players: state.players.map(player => ({ ...player, motion: "idle" })) };
}
export function trailControls(
  canvas: HTMLCanvasElement,
  follow: Pick<ReturnType<typeof createFollowCamera>, "yaw" | "orbit" | "zoom">,
  jump: boolean,
) {
  const look = bindLook(canvas, { look: follow.orbit, zoom: steps => follow.zoom(steps * 0.5) });
  let last = 0;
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
    look.clear();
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
  const action = (name: string, codes: string[], gamepad: number) => ({
    button: button(name),
    codes,
    gamepad,
    hold(down: boolean) {
      if (down) {
        held.add(name);
        taps.add(name);
      } else held.delete(name);
    },
  });
  const actions = [action("sprint", ["ShiftLeft", "ShiftRight"], 1)];
  if (jump) actions.push(action("jump", ["Space"], 0));
  let unbind = bindControls(actions);
  const jumps = pressCounter();
  return {
    clear,
    resume: jumps.resume,
    /** Turn the camera with held keys and the right stick. Pass the time of each animation frame. */
    turn(now: number) {
      look.update((now - last) / 1000);
      last = now;
    },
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
