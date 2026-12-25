import { accepts, bindable, taken } from "./controls.ts";
import { bindStick, checkDeadZone, limit } from "./movement.ts";

// Two fingers that move this much closer or apart, in CSS pixels, equal one wheel step.
const pinchPixels = 20;

/**
 * Turn a drag, a pinch, the wheel, two keys and a gamepad's right stick into camera changes.
 * Set `touch-action: none` on the canvas, or the browser scrolls and zooms the page instead.
 */
export function bindLook(
  canvas: HTMLCanvasElement,
  camera: {
    /** Receives radians. Positive `dx` turns the view left and positive `dy` raises the camera. */
    look(dx: number, dy: number): void;
    /** Receives wheel steps. A pinch gives parts of a step. Positive steps zoom out. */
    zoom(steps: number): void;
  },
  options: {
    /** Physical keys that turn left and right, by KeyboardEvent.code. The default is KeyQ and KeyE. */
    keys?: readonly [left: string, right: string];
    /** Ignore the stick up to this distance from its centre. The default is 0.2. */
    deadZone?: number;
    /** The turn for each CSS pixel of a drag. The default is 0.006. */
    radiansPerPixel?: number;
    /** The turn speed of a held key and a fully pushed stick. The default is 2. */
    radiansPerSecond?: number;
  } = {},
) {
  const { keys = ["KeyQ", "KeyE"], radiansPerPixel = 0.006, radiansPerSecond = 2 } = options;
  const deadZone = checkDeadZone(options.deadZone);
  const [left, right] = keys;
  if (keys.length !== 2 || left === right || !keys.every(bindable))
    throw new RangeError("Use two different key codes and leave Enter, Tab, Alt, Control and Meta.");
  if (![radiansPerPixel, radiansPerSecond].every(speed => Number.isFinite(speed) && speed >= 0))
    throw new RangeError("Use finite look speeds of 0 or more.");

  const doc = canvas.ownerDocument;
  const view = doc.defaultView;
  const controller = new AbortController();
  const { signal } = controller;
  const capture = { signal, capture: true };
  const stick = bindStick(doc, 2, deadZone, signal);
  const pointers = new Map<number, { x: number; y: number; mouse: boolean }>();
  const held = new Set<string>();
  // A key can go down and up between two updates.
  const taps = new Set<string>();
  function dropKeys() {
    held.clear();
    taps.clear();
  }
  function drop() {
    pointers.clear();
    dropKeys();
    stick.settle();
  }

  canvas.addEventListener(
    "pointerdown",
    event => {
      const { pointerId, clientX: x, clientY: y } = event;
      if (event.button !== 0 || (pointers.size > 1 && !pointers.has(pointerId))) return;
      canvas.setPointerCapture(pointerId);
      pointers.set(pointerId, { x, y, mouse: event.pointerType === "mouse" });
    },
    { signal },
  );
  function spread() {
    const [a, b] = pointers.values();
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  }
  canvas.addEventListener(
    "pointermove",
    event => {
      const pointer = pointers.get(event.pointerId);
      if (!pointer) return;
      // Another mouse button can keep the pointer active after the primary one rises.
      if (!(event.buttons & 1)) {
        pointers.delete(event.pointerId);
        return;
      }
      // A dialog can open during a drag. The captured pointer still reports its moves.
      if (!accepts(doc, canvas)) {
        drop();
        return;
      }
      const { x, y } = pointer;
      const before = spread();
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      if (pointers.size > 1) camera.zoom((before - spread()) / pinchPixels);
      else camera.look((x - pointer.x) * radiansPerPixel, (pointer.y - y) * radiansPerPixel);
    },
    { signal },
  );
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
    doc.addEventListener(type, event => pointers.delete(event.pointerId), capture);
  canvas.addEventListener(
    "contextmenu",
    event => {
      // An open menu takes the mouse, but a long touch asks for a menu while the finger still looks.
      for (const [id, { mouse }] of pointers) {
        if (mouse) pointers.delete(id);
        else event.preventDefault();
      }
    },
    { signal },
  );
  canvas.addEventListener(
    "wheel",
    event => {
      event.preventDefault();
      if (event.deltaY) camera.zoom(Math.sign(event.deltaY));
    },
    { signal, passive: false },
  );

  // macOS sends no keyup for a key that is down while Command is pressed or released.
  doc.addEventListener(
    "keydown",
    event => {
      if (event.key === "Meta") dropKeys();
      if (!keys.includes(event.code) || taken(event) || !accepts(doc, canvas)) return;
      event.preventDefault();
      if (event.repeat) return;
      held.add(event.code);
      taps.add(event.code);
    },
    { signal },
  );
  doc.addEventListener(
    "keyup",
    event => {
      if (event.key === "Meta") dropKeys();
      held.delete(event.code);
    },
    capture,
  );
  view?.addEventListener("blur", drop, { signal });
  view?.addEventListener("pagehide", drop, { signal });
  doc.addEventListener("visibilitychange", drop, { signal });

  return {
    /** Turn with the held keys and the right stick. Call it once per frame with the elapsed seconds. */
    update(seconds: number) {
      const push = stick.read();
      const keyed = held.size || taps.size;
      // A dialog can open during a hold. No event reports that.
      if ((push || keyed || pointers.size) && !accepts(doc, canvas)) {
        drop();
        return;
      }
      // A long pause must not become one large turn.
      const step = seconds > 0 ? Math.min(seconds, 0.1) * radiansPerSecond : 0;
      if (!step || !(push || keyed)) return;
      const down = (code: string) => Number(held.has(code) || taps.has(code));
      const { x, y } = push ? limit(push.x, push.y) : { x: 0, y: 0 };
      // Keys win over the stick on their axis.
      const turn = keyed ? down(left) - down(right) : 0 - x;
      taps.clear();
      camera.look(turn * step, y * step);
    },
    /** Drop all input. A pointer, key or stick still held must be released before it counts again. */
    clear: drop,
    unbind() {
      controller.abort();
      drop();
    },
  };
}
