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

export interface Control {
  button: HTMLButtonElement;
  /** An optional KeyboardEvent.key shortcut, such as "1" or "ArrowLeft". */
  key?: string;
  /** An optional button index in the standard gamepad layout, such as 0 for the bottom face button. */
  gamepad?: number;
  /** Runs once per activation: a native click, a shortcut press or a gamepad press. */
  run?: () => void;
  /**
   * Receives true when a pointer, shortcut or gamepad button starts to hold the control and false
   * when the last one stops. Focus loss, a hidden page, gamepad removal and unbind also report false.
   */
  hold?: (held: boolean) => void;
}

const boundButtons = new WeakSet<HTMLButtonElement>();

/** Share native button activation across mouse, touch, keyboard, gamepad and assistive input. */
export function bindControls(actions: readonly Control[]) {
  const shortcuts = new Map<string, HTMLButtonElement>();
  const padButtons = new Map<number, HTMLButtonElement>();
  const buttons = new Set<HTMLButtonElement>();
  const doc = actions[0]?.button.ownerDocument;
  for (const { button, key, gamepad, run, hold } of actions) {
    if (button.ownerDocument !== doc || buttons.has(button)) {
      throw new Error("Use distinct buttons from one document.");
    }
    if (typeof run !== "function" && typeof hold !== "function") {
      throw new Error("Give each control a run or hold callback.");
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
    if (!key || /\s/.test(key) || shortcuts.has(key) || ["Enter", "Space", "Tab"].includes(key)) {
      throw new Error("Use unique shortcuts and leave Enter, Space and Tab to the browser.");
    }
    shortcuts.set(key, button);
  }
  const controller = new AbortController();
  for (const button of buttons) boundButtons.add(button);
  controller.signal.addEventListener("abort", () => {
    for (const button of buttons) boundButtons.delete(button);
  });
  for (const [key, button] of shortcuts) {
    const original = button.getAttribute("aria-keyshortcuts");
    button.setAttribute("aria-keyshortcuts", key);
    controller.signal.addEventListener("abort", () => {
      if (original === null) button.removeAttribute("aria-keyshortcuts");
      else button.setAttribute("aria-keyshortcuts", original);
    });
  }
  const options = { signal: controller.signal };
  // A node can keep its original prototype after another document adopts it.
  const isElement = (node: EventTarget | undefined): node is Element =>
    !!node && "nodeType" in node && node.nodeType === 1;
  const enabled = (button: HTMLButtonElement) =>
    !button.matches(":disabled") && !button.closest("[hidden], [inert]");
  // Native modal dialogs make outside controls inert without an inert attribute.
  const modalSelector = (view: typeof globalThis) =>
    view.CSS.supports("selector(dialog:modal)") ? "dialog:modal" : "dialog[open]";
  const visible = (view: typeof globalThis, button: HTMLButtonElement) =>
    button.checkVisibility
      ? button.checkVisibility({ visibilityProperty: true })
      : button.getClientRects().length > 0 && view.getComputedStyle(button).visibility === "visible";
  const reachable = (button: HTMLButtonElement | undefined): button is HTMLButtonElement =>
    !!button?.isConnected && button.ownerDocument === doc && enabled(button);

  // Each control is held while any source holds it. A source is a key, pointer or gamepad button.
  const holds = new Map<HTMLButtonElement, (held: boolean) => void>();
  for (const { button, hold } of actions) if (hold) holds.set(button, hold);
  const held = new Map<string, HTMLButtonElement>();
  const holding = (button: HTMLButtonElement) => [...held.values()].includes(button);
  function press(source: string, button: HTMLButtonElement) {
    const hold = holds.get(button);
    if (!hold || held.has(source)) return;
    const first = !holding(button);
    held.set(source, button);
    if (first) hold(true);
  }
  function release(source: string) {
    const button = held.get(source);
    if (!button) return;
    held.delete(source);
    if (!holding(button)) holds.get(button)?.(false);
  }
  const releaseAll = (prefix = "") => {
    for (const source of [...held.keys()]) if (source.startsWith(prefix)) release(source);
  };
  controller.signal.addEventListener("abort", () => releaseAll());

  for (const { button, run } of actions) {
    button.addEventListener(
      "click",
      event => {
        event.preventDefault();
        if (enabled(button)) run?.();
      },
      options,
    );
    if (!holds.has(button)) continue;
    // Pointers report a hold only. Their click still runs the action once, after release.
    button.addEventListener(
      "pointerdown",
      event => {
        if (event.button === 0 && enabled(button)) press("pointer:" + event.pointerId, button);
      },
      options,
    );
  }
  for (const type of ["pointerup", "pointercancel"]) {
    doc?.addEventListener(type, event => release("pointer:" + (event as PointerEvent).pointerId), {
      ...options,
      capture: true,
    });
  }
  doc?.addEventListener(
    "keydown",
    event => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        (event.shiftKey && event.key.length !== 1)
      )
        return;
      const view = doc.defaultView;
      if (!view) return;
      const path = event.composedPath();
      const target = path[0];
      if (
        isElement(target) &&
        (("isContentEditable" in target && target.isContentEditable) ||
          target.closest("input, textarea, select"))
      )
        return;
      const button = shortcuts.get(event.key);
      if (!reachable(button)) return;
      const modal = modalSelector(view);
      const dialog = path.find(node => isElement(node) && node.matches(modal));
      if (!dialog && modal === "dialog:modal" && doc.querySelector(modal)) return;
      if (dialog && dialog !== button.closest(modal)) return;
      if (!visible(view, button)) return;
      event.preventDefault();
      if (event.repeat) return;
      // Shift can change the key between press and release, so track the physical key.
      press("key:" + (event.code || event.key), button);
      button.click();
    },
    options,
  );
  doc?.addEventListener("keyup", event => release("key:" + (event.code || event.key)), options);

  const view = doc?.defaultView;
  if (!doc || !view) return () => controller.abort();
  const reset = () => releaseAll();
  view.addEventListener("blur", reset, options);
  view.addEventListener("pagehide", reset, options);

  // Browsers expose gamepads only by polling. Track physical presses to find new ones.
  const down = new Set<string>();
  let frame = 0;
  function poll(fire: boolean) {
    let devices: readonly (Gamepad | null)[] = [];
    try {
      devices = view?.navigator.getGamepads?.() ?? [];
    } catch {
      // A permissions policy can block gamepad access. Keyboard and pointer input still work.
    }
    const active = fire && doc?.visibilityState === "visible" && doc.hasFocus();
    const seen = new Set<string>();
    for (const pad of devices) {
      if (!pad?.connected) continue;
      for (const [index, button] of padButtons) {
        const source = `pad:${pad.index}:${index}`;
        if (!pad.buttons[index]?.pressed) continue;
        seen.add(source);
        if (down.has(source)) continue;
        down.add(source);
        if (!active || !reachable(button) || !view || !visible(view, button)) continue;
        const modal = modalSelector(view);
        if (doc?.querySelector(modal) && !button.closest(modal)) continue;
        press(source, button);
        button.click();
      }
    }
    for (const source of [...down]) {
      if (seen.has(source)) continue;
      down.delete(source);
      release(source);
    }
    return devices.some(pad => pad?.connected);
  }
  function tick() {
    frame = 0;
    if (poll(true) && !controller.signal.aborted) frame = view?.requestAnimationFrame(tick) ?? 0;
  }
  function resume(fire: boolean) {
    if (!padButtons.size || controller.signal.aborted) return;
    if (frame) view?.cancelAnimationFrame(frame);
    frame = 0;
    if (poll(fire)) frame = view?.requestAnimationFrame(tick) ?? 0;
  }
  if (padButtons.size) {
    controller.signal.addEventListener("abort", () => {
      if (frame) view.cancelAnimationFrame(frame);
    });
    // A press before the binding or during a hidden page must end before it counts.
    resume(false);
    view.addEventListener("gamepadconnected", () => resume(true), options);
    view.addEventListener(
      "gamepaddisconnected",
      event => {
        const index = (event as GamepadEvent).gamepad?.index;
        if (typeof index === "number") {
          const prefix = `pad:${index}:`;
          for (const source of [...down]) if (source.startsWith(prefix)) down.delete(source);
          releaseAll(prefix);
        }
        // A stale entry for the removed gamepad must not count as a new press.
        resume(false);
      },
      options,
    );
    view.addEventListener("focus", () => resume(false), options);
  }
  doc.addEventListener(
    "visibilitychange",
    () => {
      if (doc.visibilityState === "visible") resume(false);
      else reset();
    },
    options,
  );
  return () => controller.abort();
}

type Box = { x: number; y: number; width: number; height: number };

/** Draw in canvas coordinates. Each operation preserves the caller's styles and current path. */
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
    sprite(image: CanvasImageSource, box: Box, source?: Box) {
      const { x, y, width, height } = box;
      if (source) ctx.drawImage(image, source.x, source.y, source.width, source.height, x, y, width, height);
      else ctx.drawImage(image, x, y, width, height);
    },
  };
}
