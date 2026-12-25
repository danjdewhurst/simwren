interface ControlInput {
  button: HTMLButtonElement;
  /** An optional KeyboardEvent.key shortcut, such as "1" or "ArrowLeft". */
  key?: string;
  /**
   * Physical keys by KeyboardEvent.code, such as "Space", "ShiftLeft" or "KeyF". Shift does not block them.
   * They work while CSS hides the button, because touch buttons are often hidden on a desktop.
   * The `gamepad` button of a control with codes then works too.
   */
  codes?: readonly string[];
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

// The browser needs these keys. The helper ignores every key with Alt, Control or Meta.
const reservedCode = /^((Numpad)?Enter|Tab|(Alt|Control|Meta)(Left|Right))$/;

// Space activates these elements while they or their content have focus.
const spaceRoles =
  "button checkbox menuitem menuitemcheckbox menuitemradio option radio switch tab treeitem".split(" ");
const spaceTargets = ["button, summary, audio, video", ...spaceRoles.map(role => `[role="${role}"]`)].join();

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
function modalAllows(view: View, button: HTMLElement, focus: Element | null) {
  const modal = modalSelector(view);
  const dialog = closestComposed(focus, modal);
  if (dialog) return closestComposed(button, modal) === dialog;
  if (modal !== "dialog:modal") return true;
  const open = findMatches(view.document, modal, 2);
  return !open.length || (open.length === 1 && closestComposed(button, modal) === open[0]);
}

const enabled = (node: HTMLElement) => !node.matches(":disabled") && !node.closest("[hidden], [inert]");

// These turn off everything inside them, also across open shadow roots. CSS alone does not.
const unusable = "[hidden], [inert], dialog:not([open])";

/** True if a key or a gamepad can use the element now, even while CSS hides it. */
export function accepts(doc: Document, node: HTMLElement, focus = deepFocus(doc)) {
  const view = doc.defaultView;
  return (
    !!view &&
    node.isConnected &&
    node.ownerDocument === doc &&
    enabled(node) &&
    !closestComposed(node, unusable) &&
    modalAllows(view, node, focus)
  );
}

/** Codes that a game can bind. */
export const bindable = (code: unknown) =>
  typeof code === "string" && /^\w+$/.test(code) && !reservedCode.test(code);

// A node can keep its original prototype after another document adopts it.
const isElement = (node: EventTarget | undefined): node is Element =>
  !!node && "nodeType" in node && node.nodeType === 1;

/** Another listener, the browser, an input method or a text field takes this keydown. */
export function taken(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey)
    return true;
  const target = event.composedPath()[0];
  return (
    isElement(target) &&
    (("isContentEditable" in target && target.isContentEditable === true) ||
      !!target.closest("input, textarea, select"))
  );
}

/** Read the connected gamepads. */
export function gamepads(view: View): Gamepad[] {
  try {
    return [...(view.navigator.getGamepads?.() ?? [])].filter(pad => pad?.connected) as Gamepad[];
  } catch {
    // A permissions policy can block gamepad access. Keyboard and pointer input still work.
    return [];
  }
}

/** Gamepad input counts only while the player looks at the page. */
export const attentive = (doc: Document) => doc.visibilityState === "visible" && doc.hasFocus();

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
    const devices = gamepads(view);
    const active = fire && attentive(doc);
    const seen = new Set<string>();
    for (const pad of devices) {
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
    return devices.length > 0;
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
  return bindInput(actions, shortcutOptions).unbind;
}

/** The input rules behind bindControls and bindMovement. This is internal to the UI module. */
export function bindInput(
  actions: readonly Control[],
  shortcutOptions?: {
    foldCase?: boolean;
    /** Runs after focus loss, a hidden page or pagehide ends every hold. */
    reset?: () => void;
    /** Runs after Command ends the key holds. */
    command?: () => void;
  },
) {
  const shortcuts = new Map<string, HTMLButtonElement>();
  const positions = new Map<string, HTMLButtonElement>();
  const padButtons = new Map<number, HTMLButtonElement>();
  const buttons = new Set<HTMLButtonElement>();
  const doc = actions[0]?.button.ownerDocument;
  for (const { button, key, codes = [], gamepad, run, hold } of actions as readonly ControlInput[]) {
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
    if (!Array.isArray(codes)) throw new Error("Use a list of key codes.");
    for (const code of codes) {
      if (!bindable(code) || positions.has(code)) {
        throw new Error("Use unique key codes and leave Enter, Tab, Alt, Control and Meta to the browser.");
      }
      positions.set(code, button);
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
  const visible = (view: View, button: HTMLButtonElement) =>
    button.checkVisibility
      ? button.checkVisibility({ visibilityProperty: true })
      : button.getClientRects().length > 0 && view.getComputedStyle(button).visibility === "visible";
  const reachable = (button: HTMLButtonElement | undefined): button is HTMLButtonElement =>
    !!button?.isConnected && button.ownerDocument === doc && enabled(button);
  const allowed = (button: HTMLButtonElement, focus: Element | null) => !!doc && accepts(doc, button, focus);
  const available = (button: HTMLButtonElement, focus: Element | null) =>
    !!view && allowed(button, focus) && visible(view, button);

  // Each control is held while any source holds it. A source is a key, pointer or gamepad button.
  const holds = new Map<HTMLButtonElement, (held: boolean) => void>();
  for (const { button, hold } of actions as readonly ControlInput[]) if (hold) holds.set(button, hold);
  const held = new Map<string, HTMLButtonElement>();
  const holding = (button: HTMLButtonElement) => [...held.values()].includes(button);
  // Assistive technology cannot click a disabled, removed or hidden control to end its toggled hold.
  // A gamepad hold must not continue behind a modal dialog. The poller still waits for the button to rise.
  function sweep() {
    for (const [source, button] of [...held]) {
      if (source.startsWith("pad:") && view && !modalAllows(view, button, deepFocus(view.document))) {
        release(source);
      }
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
  // macOS sends no keyup for a key that is down while Command is pressed or released.
  function commandKey(event: KeyboardEvent) {
    if (event.key !== "Meta") return;
    releaseAll("key:");
    shortcutOptions?.command?.();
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
        if (event.button !== 0 || !enabled(button)) return;
        const finger = event.pointerType === "touch" || event.pointerType === "pen";
        press((finger ? "touch:" : "pointer:") + event.pointerId, button);
      },
      options,
    );
    // An open menu cancels the touch. Listen here, because a closed shadow root hides the button from the document.
    button.addEventListener(
      "contextmenu",
      event => {
        for (const [source, target] of held) {
          if (target === button && source.startsWith("touch:")) event.preventDefault();
        }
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
  const releasePointer = (event: Event) => {
    const { pointerId } = event as PointerEvent;
    release("pointer:" + pointerId);
    release("touch:" + pointerId);
  };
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
  // A context menu takes the mouse. A long touch also asks for one while the finger is still down.
  doc?.addEventListener(
    "contextmenu",
    event => {
      if ((event as PointerEvent).pointerType === "mouse") releaseAll("touch:");
      releaseAll("pointer:");
    },
    capture,
  );
  doc?.addEventListener("pointerdown", sweep, capture);
  doc?.addEventListener(
    "keydown",
    event => {
      sweep();
      commandKey(event);
      if (taken(event)) return;
      const physical = positions.get(event.code);
      if (event.shiftKey && event.key.length !== 1 && !physical) return;
      // The path crosses open shadow roots, so it includes an interactive host.
      if (
        event.code === "Space" &&
        event.composedPath().some(node => isElement(node) && node.matches(spaceTargets))
      )
        return;
      const target = event.composedPath()[0];
      const focus = isElement(target) ? target : deepFocus(doc);
      const button =
        physical ??
        shortcuts.get(
          shortcutOptions?.foldCase && event.key.length === 1 ? event.key.toLowerCase() : event.key,
        );
      if (!button || !(physical ? allowed : available)(button, focus)) return;
      event.preventDefault();
      if (event.repeat) return;
      // Shift can change the key between press and release, so track the physical key.
      activate(pressKey(event), button);
    },
    options,
  );
  // Listen in the capture phase. A dialog that opened during the hold, such as Room options, can stop the keyup.
  doc?.addEventListener(
    "keyup",
    event => {
      commandKey(event);
      release(pressKey(event));
      // A hold callback can disable or hide the focused control. Its keyup then reaches the body.
      release(focusKey(event));
    },
    capture,
  );

  const binding = {
    signal,
    /** True if a key or gamepad can use the button now, even while CSS hides it. */
    allowed: (button: HTMLButtonElement) => !!doc && allowed(button, deepFocus(doc)),
    /** End every hold, or every hold of one button. */
    release(only?: HTMLButtonElement) {
      for (const [source, button] of [...held]) if (!only || button === only) release(source);
    },
    unbind: () => controller.abort(),
  };
  if (!doc || !view) return binding;
  const reset = () => {
    releaseAll();
    shortcutOptions?.reset?.();
  };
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
    const coded = new Set(positions.values());
    padPoller(view)({
      buttons: padButtons,
      signal,
      available: button => (coded.has(button) ? allowed : available)(button, deepFocus(doc)),
      sweep,
      press: activate,
      release,
    });
  }
  return binding;
}
