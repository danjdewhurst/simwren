import type { Snapshot } from "../game.ts";

export interface MatchDisplay {
  scores: readonly number[];
  /** A zero-based slot, a shared win, a draw, or no result yet. */
  winner?: number | "all" | "draw" | null;
  turn?: number | null;
  /** Override the automatic message, for example during solo practice. */
  message?: string;
}

function setText(node: HTMLElement, value: string) {
  if (node.textContent !== value) node.textContent = value;
}

/** Own the contents of root and status. Render only data from the local player's view. */
export function scoreboard(root: HTMLElement, status: HTMLElement, names?: readonly string[]) {
  const doc = root.ownerDocument;
  const players: { row: HTMLElement; label: HTMLElement; score: HTMLElement }[] = [];
  status.setAttribute("role", "status");
  return (
    { slot, connected }: Pick<Snapshot<unknown>, "slot" | "connected">,
    { scores, winner = null, turn = null, message }: MatchDisplay,
  ) => {
    const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < connected.length;
    if (scores.length !== connected.length || (names && names.length !== connected.length)) {
      throw new RangeError("Supply one score and one player name per slot, or omit names.");
    }
    if (!valid(slot) || (turn !== null && !valid(turn)) || (typeof winner === "number" && !valid(winner))) {
      throw new RangeError("Use a zero-based player slot for the local player, turn and winner.");
    }
    if (players.length !== connected.length) {
      players.length = 0;
      for (let i = 0; i < connected.length; i++) {
        const row = doc.createElement("div");
        const label = doc.createElement("span");
        const score = doc.createElement("strong");
        row.className = "player";
        row.dataset.slot = String(i);
        row.append(label, " ", score);
        players.push({ row, label, score });
      }
      root.replaceChildren(...players.map(player => player.row));
    }
    const name = (i: number) => names?.[i] ?? `Player ${i + 1}`;
    players.forEach(({ label, score }, i) => {
      setText(label, name(i) + (i === slot ? " (you)" : ""));
      setText(score, String(scores[i]));
    });
    function summary() {
      if (!connected.every(Boolean)) return "Waiting for players.";
      if (winner === "all") return "Everyone won!";
      if (winner === "draw") return "Draw.";
      if (winner !== null) return winner === slot ? "You won!" : name(winner) + " won.";
      if (turn === null) return "Playing";
      return turn === slot ? "Your turn" : name(turn) + "’s turn";
    }
    setText(status, message ?? summary());
  };
}

interface ControlInput {
  button: HTMLButtonElement;
  /** An optional KeyboardEvent.key shortcut, such as "1" or "ArrowLeft". */
  key?: string;
  /** An optional button index in the standard gamepad layout, such as 0 for the bottom face button. */
  gamepad?: number;
  /** Runs once per activation: a native click, a shortcut press or a gamepad press. */
  run?: () => void;
  /**
   * Receives true when a pointer, key or gamepad button starts to hold the control and false when
   * the last one stops. Focus loss, a hidden page and unbind end every hold. Removal of a gamepad
   * ends the holds of that gamepad. A hold toggled by a click without a pointer or key ends at the
   * next press or gamepad poll after its control becomes unavailable.
   */
  hold?: (held: boolean) => void;
}

/** A native button with a `run` callback, a `hold` callback or both. */
export type Control = ControlInput & ({ run: () => void } | { hold: (held: boolean) => void });

const boundButtons = new WeakSet<HTMLButtonElement>();

type View = Window & typeof globalThis;

// Report a callback error and continue, so one failure cannot leave other input stuck.
function guard(view: View | null, callback: () => void) {
  try {
    callback();
  } catch (error) {
    const report = view?.reportError ?? globalThis.reportError;
    if (typeof report === "function") report.call(view ?? globalThis, error);
    else
      queueMicrotask(() => {
        throw error;
      });
  }
}

// Native modal dialogs make outside controls inert without an inert attribute.
const modalSelector = (view: View) =>
  view.CSS.supports("selector(dialog:modal)") ? "dialog:modal" : "dialog[open]";

// Find the nearest match, crossing open shadow roots.
function closestComposed(node: Element | null, selector: string) {
  for (let element = node; element; ) {
    const match = element.closest(selector);
    if (match) return match;
    const root = element.getRootNode();
    element = "host" in root ? (root as ShadowRoot).host : null;
  }
  return null;
}

// Follow focus into open shadow roots.
function deepFocus(doc: Document) {
  let element = doc.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

// Collect up to `limit` matches, crossing open shadow roots.
function findMatches(root: Document | ShadowRoot, selector: string, limit: number, found: Element[] = []) {
  for (const element of root.querySelectorAll(selector)) {
    if (found.push(element) >= limit) return found;
  }
  for (const element of root.querySelectorAll("*")) {
    if (found.length >= limit) break;
    if (element.shadowRoot) findMatches(element.shadowRoot, selector, limit, found);
  }
  return found;
}

/**
 * While a modal dialog is open, accept only a control in the top modal. The browser keeps focus
 * inside the top modal, so the focused dialog identifies it. If focus is outside every modal and
 * one modal is open, that modal accepts its own controls. Two or more open modals block every
 * control until focus returns to one. Without `:modal` support, an open dialog limits presses only
 * while focus is inside it.
 */
function modalAllows(view: View, button: HTMLButtonElement, focus: Element | null) {
  const modal = modalSelector(view);
  const dialog = closestComposed(focus, modal);
  if (dialog) return closestComposed(button, modal) === dialog;
  if (modal !== "dialog:modal") return true;
  const open = findMatches(view.document, modal, 2);
  return !open.length || (open.length === 1 && closestComposed(button, modal) === open[0]);
}

interface PadClient {
  buttons: ReadonlyMap<number, HTMLButtonElement>;
  signal: AbortSignal;
  available(button: HTMLButtonElement): boolean;
  /** Runs once per poll, so the binding can end holds of controls that became unavailable. */
  sweep(): void;
  press(source: string, button: HTMLButtonElement): void;
  release(source: string): void;
}

const pollers = new WeakMap<View, (client: PadClient) => void>();

/**
 * Browsers expose gamepads only by polling. One poller per window tracks every physical button, so
 * one press reaches one binding: the earliest binding with an available control for that button.
 * The binding that took a press also receives its release.
 */
function padPoller(view: View) {
  const existing = pollers.get(view);
  if (existing) return existing;
  const doc = view.document;
  const clients = new Set<PadClient>();
  const down = new Set<string>();
  const owners = new Map<string, PadClient>();
  const listeners = new AbortController();
  let frame = 0;
  let polling = false;
  function poll(fire: boolean) {
    let devices: readonly (Gamepad | null)[] = [];
    try {
      devices = view.navigator.getGamepads?.() ?? [];
    } catch {
      // A permissions policy can block gamepad access. Keyboard and pointer input still work.
    }
    const active = fire && doc.visibilityState === "visible" && doc.hasFocus();
    const seen = new Set<string>();
    for (const pad of devices) {
      if (!pad?.connected) continue;
      pad.buttons.forEach((state, index) => {
        if (!state?.pressed) return;
        const source = `pad:${pad.index}:${index}`;
        seen.add(source);
        if (down.has(source)) return;
        down.add(source);
        if (!active) return;
        for (const client of clients) {
          const button = client.buttons.get(index);
          if (!button || client.signal.aborted || !client.available(button)) continue;
          owners.set(source, client);
          client.press(source, button);
          break;
        }
      });
    }
    for (const source of [...down]) if (!seen.has(source)) lift(source);
    for (const client of [...clients]) if (!client.signal.aborted) client.sweep();
    return devices.some(pad => pad?.connected);
  }
  function lift(source: string) {
    down.delete(source);
    const owner = owners.get(source);
    owners.delete(source);
    owner?.release(source);
  }
  function resume(fire: boolean) {
    // A callback can focus the window during a poll. That poll schedules the next frame.
    if (polling) return;
    if (frame) view.cancelAnimationFrame(frame);
    frame = 0;
    polling = true;
    let connected = true;
    try {
      connected = poll(fire);
    } finally {
      polling = false;
      if (connected && clients.size) frame = view.requestAnimationFrame(() => resume(true));
    }
  }
  const options = { signal: listeners.signal };
  view.addEventListener("gamepadconnected", () => resume(true), options);
  view.addEventListener(
    "gamepaddisconnected",
    event => {
      const index = (event as GamepadEvent).gamepad?.index;
      if (typeof index === "number") {
        for (const source of [...down]) if (source.startsWith(`pad:${index}:`)) lift(source);
      }
      // A stale entry for the removed gamepad must not count as a new press.
      resume(false);
    },
    options,
  );
  // A press during focus loss or a hidden page must end before it counts.
  view.addEventListener("focus", () => resume(false), options);
  doc.addEventListener(
    "visibilitychange",
    () => {
      if (doc.visibilityState === "visible") resume(false);
    },
    options,
  );
  function add(client: PadClient) {
    clients.add(client);
    client.signal.addEventListener("abort", () => {
      clients.delete(client);
      for (const [source, owner] of owners) if (owner === client) owners.delete(source);
      if (clients.size) return;
      listeners.abort();
      if (frame) view.cancelAnimationFrame(frame);
      frame = 0;
      pollers.delete(view);
    });
    // A button already down when the poll starts must rise before it counts.
    if (!frame) resume(false);
  }
  pollers.set(view, add);
  return add;
}

/** Share native button activation across mouse, touch, keyboard, gamepad and assistive input. */
export function bindControls(actions: readonly Control[], shortcutOptions?: { foldCase?: boolean }) {
  const shortcuts = new Map<string, HTMLButtonElement>();
  const padButtons = new Map<number, HTMLButtonElement>();
  const buttons = new Set<HTMLButtonElement>();
  const doc = actions[0]?.button.ownerDocument;
  for (const { button, key, gamepad, run, hold } of actions as readonly ControlInput[]) {
    if (button.ownerDocument !== doc || buttons.has(button)) {
      throw new Error("Use distinct buttons from one document.");
    }
    const callback = (value: unknown) => value === undefined || typeof value === "function";
    if (!callback(run) || !callback(hold) || (!run && !hold)) {
      throw new Error("Give each control a run function, a hold function or both.");
    }
    if (boundButtons.has(button)) throw new Error("Unbind this button before binding it again.");
    buttons.add(button);
    if (gamepad !== undefined) {
      if (!Number.isSafeInteger(gamepad) || gamepad < 0 || padButtons.has(gamepad)) {
        throw new Error("Use a unique non-negative integer gamepad button for each control.");
      }
      padButtons.set(gamepad, button);
    }
    if (key === undefined) continue;
    if (
      (shortcutOptions?.foldCase && key.length === 1 && key !== key.toLowerCase()) ||
      !key ||
      /\s/.test(key) ||
      shortcuts.has(key) ||
      ["Enter", "Space", "Tab"].includes(key)
    ) {
      throw new Error("Use unique shortcuts and leave Enter, Space and Tab to the browser.");
    }
    shortcuts.set(key, button);
  }
  const controller = new AbortController();
  const { signal } = controller;
  for (const button of buttons) boundButtons.add(button);
  signal.addEventListener("abort", () => {
    for (const button of buttons) boundButtons.delete(button);
  });
  for (const [key, button] of shortcuts) {
    const original = button.getAttribute("aria-keyshortcuts");
    button.setAttribute("aria-keyshortcuts", key);
    signal.addEventListener("abort", () => {
      if (original === null) button.removeAttribute("aria-keyshortcuts");
      else button.setAttribute("aria-keyshortcuts", original);
    });
  }
  const options = { signal };
  const view = doc?.defaultView ?? null;
  const call = (callback: () => void) => guard(view, callback);
  // A node can keep its original prototype after another document adopts it.
  const isElement = (node: EventTarget | undefined): node is Element =>
    !!node && "nodeType" in node && node.nodeType === 1;
  const enabled = (button: HTMLButtonElement) =>
    !button.matches(":disabled") && !button.closest("[hidden], [inert]");
  const visible = (view: View, button: HTMLButtonElement) =>
    button.checkVisibility
      ? button.checkVisibility({ visibilityProperty: true })
      : button.getClientRects().length > 0 && view.getComputedStyle(button).visibility === "visible";
  const reachable = (button: HTMLButtonElement | undefined): button is HTMLButtonElement =>
    !!button?.isConnected && button.ownerDocument === doc && enabled(button);
  const available = (button: HTMLButtonElement, focus: Element | null) =>
    !!view && reachable(button) && modalAllows(view, button, focus) && visible(view, button);

  // Each control is held while any source holds it. A source is a key, pointer or gamepad button.
  const holds = new Map<HTMLButtonElement, (held: boolean) => void>();
  for (const { button, hold } of actions as readonly ControlInput[]) if (hold) holds.set(button, hold);
  const held = new Map<string, HTMLButtonElement>();
  const holding = (button: HTMLButtonElement) => [...held.values()].includes(button);
  // Assistive technology cannot click a disabled, removed or hidden control to end its toggled hold.
  function sweep() {
    for (const [source, button] of [...held]) {
      if (source.startsWith("assist:") && !(reachable(button) && !!view && visible(view, button))) {
        release(source);
      }
    }
  }
  function press(source: string, button: HTMLButtonElement) {
    sweep();
    const hold = holds.get(button);
    if (signal.aborted || !hold || held.has(source)) return;
    const first = !holding(button);
    held.set(source, button);
    if (!first) return;
    button.dataset.held = "";
    call(() => hold(true));
  }
  function release(source: string) {
    const button = held.get(source);
    if (!button) return;
    held.delete(source);
    if (holding(button)) return;
    delete button.dataset.held;
    const hold = holds.get(button);
    if (hold) call(() => hold(false));
  }
  const releaseAll = (prefix = "") => {
    for (const source of [...held.keys()]) if (source.startsWith(prefix)) release(source);
  };
  signal.addEventListener("abort", () => releaseAll());

  // The helper clicks a control for a shortcut or a gamepad press. A hold-only control ignores that click.
  let clicking = false;
  function activate(source: string, button: HTMLButtonElement) {
    press(source, button);
    if (signal.aborted) return;
    clicking = true;
    try {
      button.click();
    } finally {
      clicking = false;
    }
  }
  const pressKey = (event: KeyboardEvent) => "key:" + (event.code || event.key);
  const focusKey = (event: KeyboardEvent) => "key:focus:" + (event.code || event.key);
  (actions as readonly ControlInput[]).forEach(({ button, run }, index) => {
    button.addEventListener(
      "click",
      event => {
        event.preventDefault();
        if (!enabled(button)) return;
        if (run) call(run);
        // A click with no pointer or key behind it, for example from assistive technology, toggles the hold.
        else if (!clicking && (event as MouseEvent).detail === 0) {
          const source = "assist:" + index;
          if (held.has(source)) release(source);
          else press(source, button);
        }
      },
      options,
    );
    if (!holds.has(button)) return;
    // Pointers report a hold only. Their click still runs the action once, after release.
    button.addEventListener(
      "pointerdown",
      event => {
        if (event.button === 0 && enabled(button)) press("pointer:" + event.pointerId, button);
      },
      options,
    );
    if (run) return;
    // A hold-only control has no click action, so Enter and Space hold it while it has focus.
    const activation = (event: KeyboardEvent) => event.key === "Enter" || event.key === " ";
    button.addEventListener(
      "keydown",
      event => {
        if (!activation(event)) return;
        // Block native activation with every modifier, so its click cannot toggle an assistive hold.
        event.preventDefault();
        if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        if (enabled(button)) press(focusKey(event), button);
      },
      options,
    );
    button.addEventListener(
      "keyup",
      event => {
        // Space activates a button on release. The hold already ended, so skip that click.
        if (activation(event)) event.preventDefault();
        // A modifier pressed during the hold must not keep it.
        release(focusKey(event));
      },
      options,
    );
    button.addEventListener("blur", () => releaseAll("key:focus:"), options);
  });
  const releasePointer = (event: Event) => release("pointer:" + (event as PointerEvent).pointerId);
  const capture = { ...options, capture: true };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    doc?.addEventListener(type, releasePointer, capture);
  }
  // Some browsers send no pointerup to a disabled button. A later event without buttons ends the hold.
  for (const type of ["pointermove", "pointerover", "pointerout"]) {
    doc?.addEventListener(
      type,
      event => {
        if ((event as PointerEvent).buttons === 0) releasePointer(event);
      },
      capture,
    );
  }
  // A context menu takes the pointer. A long touch can open one without a pointerup.
  doc?.addEventListener("contextmenu", () => releaseAll("pointer:"), capture);
  doc?.addEventListener("pointerdown", sweep, capture);
  doc?.addEventListener(
    "keydown",
    event => {
      sweep();
      // macOS sends no keyup for a key that is down while Command is pressed or released.
      if (event.key === "Meta") releaseAll("key:");
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        (event.shiftKey && event.key.length !== 1)
      )
        return;
      const target = event.composedPath()[0];
      if (
        isElement(target) &&
        (("isContentEditable" in target && target.isContentEditable) ||
          target.closest("input, textarea, select"))
      )
        return;
      const button = shortcuts.get(
        shortcutOptions?.foldCase && event.key.length === 1 ? event.key.toLowerCase() : event.key,
      );
      if (!button || !available(button, isElement(target) ? target : deepFocus(doc))) return;
      event.preventDefault();
      if (event.repeat) return;
      // Shift can change the key between press and release, so track the physical key.
      activate(pressKey(event), button);
    },
    options,
  );
  doc?.addEventListener(
    "keyup",
    event => {
      if (event.key === "Meta") releaseAll("key:");
      release(pressKey(event));
      // A hold callback can disable or hide the focused control. Its keyup then reaches the body.
      release(focusKey(event));
    },
    options,
  );

  if (!doc || !view) return () => controller.abort();
  const reset = () => releaseAll();
  view.addEventListener("blur", reset, options);
  view.addEventListener("pagehide", reset, options);
  doc.addEventListener(
    "visibilitychange",
    () => {
      if (doc.visibilityState !== "visible") reset();
    },
    options,
  );
  if (padButtons.size) {
    padPoller(view)({
      buttons: padButtons,
      signal,
      available: button => available(button, deepFocus(doc)),
      sweep,
      press: activate,
      release,
    });
  }
  return () => controller.abort();
}

/** A rectangle: the top left corner, then the size. */
export type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** A sprite sheet, such as `SpriteSheet` from simwren/assets. `frame` returns a source box in image pixels. */
export interface Sheet {
  readonly image: CanvasImageSource;
  /** The number of frames: a positive integer. */
  readonly count: number;
  frame(index: number): Box;
}

/** A browser-side animation: zero-based sheet frame indices shown at `fps`. `loop` defaults to true. */
export interface Clip {
  readonly frames: readonly number[];
  readonly fps: number;
  readonly loop?: boolean;
}

/** A 2D view: the world point at the canvas top left and the canvas units per world unit. */
export interface Camera {
  readonly x: number;
  readonly y: number;
  /** Canvas units per world unit. Defaults to 1. */
  readonly zoom?: number;
}

/** One draw call in `layers`. Lower layers draw first, then lower depths, then earlier items. */
export interface Layered {
  readonly layer: number;
  /** Order within a layer, for example the world y coordinate. Defaults to 0. */
  readonly depth?: number;
  readonly draw: () => void;
}

const finite = (...values: number[]) => values.every(Number.isFinite);

function checkClip({ frames, fps, loop }: Clip, count = Number.POSITIVE_INFINITY) {
  if (!Array.isArray(frames) || frames.length === 0) throw new RangeError("Give a clip at least one frame.");
  const bad = frames.find(index => !Number.isSafeInteger(index) || index < 0 || index >= count);
  if (bad !== undefined) {
    const range = Number.isFinite(count) ? `from 0 to ${count - 1}` : "that are non-negative integers";
    throw new RangeError(`Clip frame ${String(bad)} is invalid. Use sheet frame indices ${range}.`);
  }
  if (!(Number.isFinite(fps) && fps > 0)) throw new RangeError("Use a positive, finite clip fps.");
  if (loop !== undefined && typeof loop !== "boolean") {
    throw new RangeError("Use true or false for the clip loop, or omit it.");
  }
}

/**
 * Return the sheet frame index that `clip` shows `ms` milliseconds after it starts. Frame k of the clip starts
 * at k × 1000 / fps ms, computed exactly as that expression. A looping clip repeats. Otherwise the last frame
 * stays. A negative time shows the first frame, because an animation frame timestamp can come slightly before
 * the start time. Pass the elapsed time from the browser clock: animation is display state and never enters
 * game state.
 */
export function frameAt(clip: Clip, ms: number): number {
  checkClip(clip);
  if (!Number.isFinite(ms) || ms > Number.MAX_SAFE_INTEGER)
    throw new RangeError("Use a finite animation time in milliseconds, at most Number.MAX_SAFE_INTEGER.");
  const { frames, fps, loop = true } = clip;
  const time = Math.max(0, ms);
  const start = (k: number) => (k * 1000) / fps;
  // The quotient can round to either side of a whole number, so correct it against the start times.
  let step = Math.floor((time * fps) / 1000);
  if (start(step + 1) <= time) step++;
  else if (step > 0 && start(step) > time) step--;
  return frames[loop ? step % frames.length : Math.min(step, frames.length - 1)] as number;
}

/**
 * Center a camera on a world point and keep the view inside the world from (0, 0) to its width and height.
 * `canvas` is the drawing size in the canvas units that `camera` uses: canvas pixels when no other transform
 * is active. A world smaller than the view stays centered on that axis.
 */
export function follow(
  point: { readonly x: number; readonly y: number },
  canvas: { readonly width: number; readonly height: number; readonly zoom?: number },
  world: { readonly width: number; readonly height: number },
): Required<Camera> {
  const zoom = canvas.zoom ?? 1;
  if (
    !finite(point.x, point.y, canvas.width, canvas.height, world.width, world.height, zoom) ||
    !(zoom > 0)
  ) {
    throw new RangeError("Use finite camera inputs and a positive, finite zoom.");
  }
  if (!(canvas.width > 0 && canvas.height > 0 && world.width > 0 && world.height > 0)) {
    throw new RangeError("Use a positive canvas and world width and height.");
  }
  const axis = (at: number, size: number, extent: number) => {
    const visible = size / zoom;
    if (extent <= visible) return (extent - visible) / 2;
    return Math.min(Math.max(at - visible / 2, 0), extent - visible);
  };
  return { x: axis(point.x, canvas.width, world.width), y: axis(point.y, canvas.height, world.height), zoom };
}

/**
 * Draw in the context's current coordinates: canvas pixels unless the caller or `camera` sets a transform.
 * Each operation preserves the caller's styles and current path.
 */
export function canvas2d(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This game needs a 2D canvas.");
  const paint = (color: string, draw: (context: CanvasRenderingContext2D) => void) => {
    ctx.save();
    try {
      ctx.fillStyle = color;
      draw(ctx);
    } finally {
      ctx.restore();
    }
  };
  function rect(x: number, y: number, width: number, height: number, color: string) {
    paint(color, c => c.fillRect(x, y, width, height));
  }
  const sprite = (image: CanvasImageSource, box: Box, source?: Box) => {
    const { x, y, width, height } = box;
    if (source) ctx.drawImage(image, source.x, source.y, source.width, source.height, x, y, width, height);
    else ctx.drawImage(image, x, y, width, height);
  };
  return {
    ctx,
    clear() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    rect,
    circle(x: number, y: number, radius: number, color: string) {
      const path = new Path2D();
      path.arc(x, y, radius, 0, 2 * Math.PI);
      paint(color, c => c.fill(path));
    },
    text(value: string, x: number, y: number, font: string, color: string) {
      paint(color, c => {
        c.font = font;
        c.textAlign = "center";
        c.textBaseline = "middle";
        c.fillText(value, x, y);
      });
    },
    grid(columns: number, rows: number, draw: (cell: Box & { column: number; row: number }) => void) {
      if (![columns, rows].every(n => Number.isSafeInteger(n) && n > 0)) {
        throw new RangeError("Use positive integer grid dimensions.");
      }
      const width = canvas.width / columns;
      const height = canvas.height / rows;
      for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
          draw({ column, row, x: column * width, y: row * height, width, height });
        }
      }
    },
    bar(box: Box, fraction: number, color: string, track: string) {
      if (!Number.isFinite(fraction)) throw new RangeError("Use a finite progress fraction.");
      const { x, y, width, height } = box;
      rect(x, y, width, height, track);
      rect(x, y, width * Math.min(1, Math.max(0, fraction)), height, color);
    },
    sprite,
    /**
     * Draw the frame of `clip` at `ms` from `sheet` into `box`, like `sprite(image, box, source)`. Every clip frame
     * must exist in the sheet.
     */
    animate(sheet: Sheet, box: Box, clip: Clip, ms: number) {
      if (!(Number.isSafeInteger(sheet.count) && sheet.count > 0)) {
        throw new RangeError("Use a sprite sheet with a positive integer frame count.");
      }
      checkClip(clip, sheet.count);
      sprite(sheet.image, box, sheet.frame(frameAt(clip, ms)));
    },
    /**
     * Draw in world coordinates. The offset rounds to whole units of the current coordinates, which are canvas
     * pixels when no other transform is active. A callback that calls `ctx.save()` must restore it before it
     * returns or throws, or its state stays on the stack.
     */
    camera(view: Camera, draw: () => void) {
      const zoom = view.zoom ?? 1;
      if (!finite(view.x, view.y) || !(Number.isFinite(zoom) && zoom > 0)) {
        throw new RangeError("Use a finite camera position and a positive, finite zoom.");
      }
      ctx.save();
      try {
        ctx.translate(-Math.round(view.x * zoom), -Math.round(view.y * zoom));
        ctx.scale(zoom, zoom);
        draw();
      } finally {
        ctx.restore();
      }
    },
    /**
     * Draw items by layer, then depth, then list order. Each draw starts with the canvas state from before the
     * call. Like `camera`, an item that calls `ctx.save()` must restore it before it returns or throws.
     */
    layers(items: readonly Layered[]) {
      const order = items.map((item, index) => {
        const depth = item.depth ?? 0;
        if (!finite(item.layer, depth)) throw new RangeError("Use a finite layer and depth for each item.");
        return { item, index, depth };
      });
      order.sort((a, b) => a.item.layer - b.item.layer || a.depth - b.depth || a.index - b.index);
      for (const { item } of order) {
        ctx.save();
        try {
          item.draw();
        } finally {
          ctx.restore();
        }
      }
    },
  };
}

/** One shortcut and standard pad button per action. Touch names identify native button positions. */
export interface PlayerBinding {
  key: string;
  gamepad: number;
  touch: string;
}

export interface PlayerPreferences {
  controls: Record<string, PlayerBinding>;
  sound: { on: boolean; muted: boolean; effects: number; music: number };
  subtitles: boolean;
  subtitleScale: number;
  reducedMotion: boolean;
  palette: "default" | "contrast" | "ocean";
}

type PreferenceProblem = { reason: "invalid" | "conflict"; action?: string; field?: keyof PlayerBinding };

/** Validate a complete profile before replacing any active controls. Names and touch slots come from defaults. */
export function preferenceProblem(defaults: PlayerPreferences, candidate: unknown): PreferenceProblem | null {
  const invalid = { reason: "invalid" } as const;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return invalid;
  const { sound, controls, subtitles, subtitleScale, reducedMotion, palette } =
    candidate as Partial<PlayerPreferences>;
  const volume = (v: unknown) => typeof v === "number" && v >= 0 && v <= 1;
  if (
    !sound ||
    typeof sound.on !== "boolean" ||
    typeof sound.muted !== "boolean" ||
    !volume(sound.music) ||
    !volume(sound.effects) ||
    typeof subtitles !== "boolean" ||
    typeof reducedMotion !== "boolean" ||
    typeof subtitleScale !== "number" ||
    !(subtitleScale >= 1 && subtitleScale <= 2) ||
    !(palette === "default" || palette === "contrast" || palette === "ocean") ||
    !controls ||
    typeof controls !== "object" ||
    Array.isArray(controls) ||
    Object.keys(controls).length !== Object.keys(defaults.controls).length
  )
    return invalid;
  const slots = new Set(Object.values(defaults.controls).map(binding => binding.touch));
  const seen = { key: new Set<string>(), gamepad: new Set<number>(), touch: new Set<string>() };
  for (const action of Object.keys(defaults.controls)) {
    const binding = controls[action];
    if (!Object.hasOwn(controls, action) || !binding) return { ...invalid, action };
    const { key, gamepad, touch } = binding;
    if (typeof key !== "string" || !/^(?:[a-z0-9]|Arrow(?:Up|Down|Left|Right))$/.test(key))
      return { ...invalid, action, field: "key" };
    if (!Number.isInteger(gamepad) || gamepad < 0 || gamepad > 16)
      return { ...invalid, action, field: "gamepad" };
    if (typeof touch !== "string" || !touch || !slots.has(touch))
      return { ...invalid, action, field: "touch" };
    for (const field of ["key", "gamepad", "touch"] as const) {
      const used: ReadonlySet<string | number> = seen[field];
      if (used.has(binding[field])) return { reason: "conflict", action, field };
    }
    seen.key.add(key);
    seen.gamepad.add(gamepad);
    seen.touch.add(touch);
  }
  return null;
}

/** Pass a game-specific player id. Reads and writes also work with a custom storage adapter. */
export function playerPreferences(
  player: string,
  defaults: PlayerPreferences,
  storage?: Pick<Storage, "getItem" | "setItem">,
) {
  if (!player || preferenceProblem(defaults, defaults))
    throw new Error("Supply a player id and valid, distinct default controls.");
  const key = "simwren:preferences:" + player;
  const initial = structuredClone(defaults);
  function load(): PlayerPreferences {
    try {
      const saved = JSON.parse((storage ?? localStorage).getItem(key) ?? "null");
      if (saved?.version === 1 && !preferenceProblem(initial, saved.value)) return saved.value;
    } catch {
      // A browser may deny even read access.
    }
    return structuredClone(initial);
  }
  let current = load();
  function save(next: PlayerPreferences) {
    const problem = preferenceProblem(initial, next);
    if (problem) return { problem, persisted: false };
    current = structuredClone(next);
    try {
      (storage ?? localStorage).setItem(key, JSON.stringify({ version: 1, value: current }));
      return { problem: null, persisted: true };
    } catch {
      return { problem: null, persisted: false };
    }
  }
  return { read: () => structuredClone(current), save, reset: () => save(initial) };
}

/** Render the current cue as plain text even when audio cannot start. Pass null to clear it. */
export function subtitle(
  node: HTMLElement,
  preferences: Pick<PlayerPreferences, "subtitles" | "subtitleScale">,
  cue: { speaker: string; text: string } | null,
) {
  node.hidden = !preferences.subtitles || !cue;
  node.style.fontSize = `${preferences.subtitleScale}rem`;
  node.textContent = cue && preferences.subtitles ? `${cue.speaker}: ${cue.text}` : "";
}
