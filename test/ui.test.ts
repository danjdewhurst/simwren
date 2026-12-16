import assert from "node:assert/strict";
import test from "node:test";
import { bindControls, canvas2d, type Control, scoreboard } from "../src/client/ui.ts";

class Label {
  ownerDocument = { createElement: () => new Label() };
  children: (Label | string)[] = [];
  dataset = {};
  textContent = "";
  role = "";
  setAttribute(key: string, value: string) {
    assert.equal(key, "role");
    this.role = value;
  }
  replaceChildren(...children: Label[]) {
    this.children = children;
  }
  append(...children: (Label | string)[]) {
    this.children.push(...children);
  }
  get text(): string {
    return (
      this.textContent + this.children.map(child => (typeof child === "string" ? child : child.text)).join("")
    );
  }
}

test("scoreboard uses slot order and updates existing labels on a reset", () => {
  const root = new Label();
  const status = new Label();
  const show = scoreboard(root as unknown as HTMLElement, status as unknown as HTMLElement, ["Coral", "Sky"]);
  const pair = { slot: 1, connected: [true, true] };
  const scores = [3, 9];
  show(pair, { scores, turn: 0 });
  assert.equal(status.role, "status");
  assert.equal(status.text, "Coral’s turn");
  assert.equal(root.text, "Coral 3Sky (you) 9");
  const first = root.children[0];
  for (const [winner, result] of [
    [1, "You won!"],
    [0, "Coral won."],
    ["all", "Everyone won!"],
    ["draw", "Draw."],
  ] as const) {
    show(pair, { scores, winner, turn: 1 });
    assert.equal(status.text, result);
  }
  show({ slot: 0, connected: [true, false] }, { scores: [0, 0] });
  assert.equal(status.text, "Waiting for players.");
  assert.equal(root.text, "Coral (you) 0Sky 0");
  assert.equal(root.children[0], first);
  show(pair, { scores, message: "Round 2" });
  assert.equal(status.text, "Round 2");
  show(pair, { scores });
  assert.equal(status.text, "Playing");
  assert.throws(() => show(pair, { scores: [1] }), RangeError);
  assert.throws(() => show(pair, { scores, winner: 2 }), RangeError);
  assert.throws(() => show(pair, { scores, turn: -1 }), RangeError);
  assert.throws(() => show({ ...pair, slot: 0.5 }, { scores }), RangeError);
  assert.equal(status.text, "Playing");
});

test("bindings reject conflicting controls before any listeners attach", () => {
  const action = { button: {} as HTMLButtonElement, key: "a", run() {} };
  assert.throws(() => bindControls([action, action]), /distinct buttons/);
  assert.throws(
    () => bindControls([action, { ...action, button: {} as HTMLButtonElement }]),
    /unique shortcuts/,
  );
  for (const key of ["", "Enter", " ", "Tab"]) {
    assert.throws(() => bindControls([{ ...action, key }]), /unique shortcuts/);
  }
  const pad = { button: {} as HTMLButtonElement, gamepad: 0, run() {} };
  assert.throws(
    () => bindControls([pad, { ...pad, button: {} as HTMLButtonElement }]),
    /unique non-negative integer gamepad/,
  );
  for (const gamepad of [-1, 1.5, Number.NaN]) {
    assert.throws(() => bindControls([{ ...pad, gamepad }]), /gamepad button/);
  }
  // @ts-expect-error A control needs a run or hold callback.
  assert.throws(() => bindControls([{ button: {} as HTMLButtonElement }]), /run function, a hold function/);
  assert.throws(
    () => bindControls([{ button: {} as HTMLButtonElement, run: "go" as unknown as () => void }]),
    /run function/,
  );
});

// A minimal window, document and button. Node's EventTarget supports listener signals and capture.
class FakeWindow extends EventTarget {
  document: FakeDocument;
  errors: unknown[] = [];
  pads: { index: number; connected: boolean; buttons: { pressed: boolean }[] }[] = [];
  frames = new Map<number, () => void>();
  nextFrame = 1;
  navigator = { getGamepads: () => this.pads };
  CSS = { supports: () => true };
  constructor() {
    super();
    this.document = new FakeDocument(this);
  }
  requestAnimationFrame(callback: () => void) {
    this.frames.set(this.nextFrame, callback);
    return this.nextFrame++;
  }
  cancelAnimationFrame(id: number) {
    this.frames.delete(id);
  }
  frame() {
    const pending = [...this.frames.values()];
    this.frames.clear();
    for (const callback of pending) callback();
  }
  reportError(error: unknown) {
    this.errors.push(error);
  }
  connect(index: number) {
    const pad = { index, connected: true, buttons: Array.from({ length: 17 }, () => ({ pressed: false })) };
    this.pads[index] = pad;
    this.dispatchEvent(Object.assign(new Event("gamepadconnected"), { gamepad: pad }));
  }
  disconnect(index: number) {
    const pad = this.pads[index];
    assert(pad);
    pad.connected = false;
    this.dispatchEvent(Object.assign(new Event("gamepaddisconnected"), { gamepad: pad }));
  }
  /** Change one gamepad button and run one animation frame. */
  pad(index: number, button: number, pressed: boolean) {
    const state = this.pads[index]?.buttons[button];
    assert(state);
    state.pressed = pressed;
    this.frame();
  }
}

class FakeDocument extends EventTarget {
  visibilityState = "visible";
  focused = true;
  activeElement = null;
  /** Open modal dialogs, as `dialog:modal` finds them. */
  modals: object[] = [];
  defaultView: FakeWindow;
  constructor(view: FakeWindow) {
    super();
    this.defaultView = view;
  }
  hasFocus() {
    return this.focused;
  }
  querySelector() {
    return null;
  }
  querySelectorAll(selector: string) {
    return selector === "dialog:modal" ? this.modals : [];
  }
  /** Dispatch a key event and report whether the helper prevented its default action. */
  key(type: string, key: string, init: Record<string, unknown> = {}, target: EventTarget = this) {
    const event = Object.assign(new Event(type, { cancelable: true }), { key, code: "", ...init });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }
  pointer(type: string, init: Record<string, unknown>, target: EventTarget = this) {
    target.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), { button: 0, buttons: 0, ...init }),
    );
  }
}

class FakeButton extends EventTarget {
  nodeType = 1;
  isConnected = true;
  disabled = false;
  shown = true;
  /** The modal dialog that contains this button. */
  dialog: object | null = null;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  ownerDocument: FakeDocument;
  constructor(doc: FakeDocument) {
    super();
    this.ownerDocument = doc;
  }
  matches(selector: string) {
    return selector === ":disabled" && this.disabled;
  }
  closest(selector: string) {
    return selector === "dialog:modal" ? this.dialog : null;
  }
  getRootNode() {
    return this.ownerDocument;
  }
  checkVisibility() {
    return this.shown;
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  /** A click without a pointer, as from assistive technology or HTMLElement.click(). */
  click(detail = 0) {
    this.dispatchEvent(Object.assign(new Event("click", { cancelable: true }), { detail }));
  }
}

function fakePage() {
  const view = new FakeWindow();
  const log: string[] = [];
  const button = (name: string, init: Partial<Control> = {}) => {
    const node = new FakeButton(view.document);
    return {
      button: node as unknown as HTMLButtonElement,
      run: () => log.push(name),
      hold: (held: boolean) => log.push(name + (held ? " down" : " up")),
      ...init,
    } as Control;
  };
  const take = () => log.splice(0);
  return { view, doc: view.document, log, button, take };
}

test("one gamepad press reaches one binding, and each pad holds a control separately", () => {
  const { view, button, take } = fakePage();
  const first = button("first", { gamepad: 0 });
  const unbindFirst = bindControls([first]);
  const unbindSecond = bindControls([button("second", { gamepad: 0 })]);
  view.connect(0);
  view.pad(0, 0, true);
  assert.deepEqual(take(), ["first down", "first"]);
  view.pad(0, 0, false);
  assert.deepEqual(take(), ["first up"]);
  (first.button as unknown as FakeButton).disabled = true;
  view.pad(0, 0, true);
  view.pad(0, 0, false);
  assert.deepEqual(take(), ["second down", "second", "second up"]);
  unbindFirst();
  unbindSecond();

  // Two gamepads hold one control until both release. Removal ends only the removed pad's hold.
  const pair = bindControls([button("move", { gamepad: 14 })]);
  view.connect(1);
  view.pad(0, 14, true);
  view.pad(1, 14, true);
  assert.deepEqual(take(), ["move down", "move", "move"]);
  view.disconnect(0);
  view.frame();
  assert.deepEqual(take(), []);
  view.pad(1, 14, false);
  assert.deepEqual(take(), ["move up"]);
  // A button already down when a binding starts must rise before it counts.
  view.connect(0);
  view.pad(0, 14, true);
  assert.deepEqual(take(), ["move down", "move"]);
  pair();
  assert.deepEqual(take(), ["move up"]);
  const late = bindControls([button("late", { gamepad: 14 })]);
  view.frame();
  assert.deepEqual(take(), []);
  view.pad(0, 14, false);
  view.pad(0, 14, true);
  assert.deepEqual(take(), ["late down", "late"]);
  late();
  assert.equal(view.frames.size, 0, "The last unbind stops the poll");
});

test("a throwing callback is reported and later input still works", () => {
  const { view, doc, button, take } = fakePage();
  const fail = (label: string) => () => {
    throw new Error(label);
  };
  const unbind = bindControls([
    button("a", { gamepad: 0, key: "a", hold: fail("hold a") }),
    button("b", { gamepad: 1, key: "b", run: fail("run b") }),
  ]);
  view.connect(0);
  view.pad(0, 0, true);
  view.pad(0, 1, true);
  assert.deepEqual(take(), ["a", "b down"]);
  assert.equal(view.frames.size, 1, "The poll continues after an error");
  doc.key("keydown", "a", { code: "KeyA" });
  doc.key("keydown", "b", { code: "KeyB" });
  assert.deepEqual(take(), ["a"]);
  unbind();
  // Each release runs although the first one throws.
  assert.deepEqual(take(), ["b up"]);
  assert.deepEqual(
    view.errors.map(error => (error as Error).message),
    ["hold a", "run b", "run b", "hold a"],
  );
});

test("unbind inside a callback stops the binding at once", () => {
  const { view, doc, button, take } = fakePage();
  const unbind = bindControls([
    button("a", { gamepad: 0, run: () => unbind() }),
    button("b", { gamepad: 1 }),
  ]);
  view.connect(0);
  const pad = view.pads[0];
  assert(pad?.buttons[0] && pad.buttons[1]);
  pad.buttons[0].pressed = pad.buttons[1].pressed = true;
  view.frame();
  assert.deepEqual(take(), ["a down", "a up"]);
  assert.equal(view.frames.size, 0);
  view.pad(0, 1, false);
  view.pad(0, 1, true);
  assert.deepEqual(take(), []);

  const again = bindControls([button("c", { key: "c", hold: () => again() })]);
  doc.key("keydown", "c");
  doc.key("keyup", "c");
  assert.deepEqual(take(), []);
});

test("Command, focus loss and a hidden page end key holds", () => {
  const { view, doc, button, take } = fakePage();
  const unbind = bindControls([button("h", { key: "h" })]);
  for (const end of [
    () => doc.key("keydown", "Meta", { metaKey: true }),
    () => doc.key("keyup", "Meta"),
    () => view.dispatchEvent(new Event("blur")),
    () => view.dispatchEvent(new Event("pagehide")),
    () => {
      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
      doc.visibilityState = "visible";
    },
  ]) {
    assert(doc.key("keydown", "h", { code: "KeyH" }));
    end();
    assert.deepEqual(take(), ["h down", "h", "h up"]);
    doc.key("keyup", "h", { code: "KeyH" });
    assert.deepEqual(take(), []);
  }
  unbind();
});

test("pointer holds end on cancel, lost capture, a context menu and an event without buttons", () => {
  const { doc, button, take } = fakePage();
  const control = button("p");
  const node = control.button as unknown as FakeButton;
  const unbind = bindControls([control]);
  const ends: [string, Record<string, unknown>][] = [
    ["pointerup", { pointerId: 1 }],
    ["pointercancel", { pointerId: 1 }],
    ["lostpointercapture", { pointerId: 1 }],
    ["contextmenu", {}],
    ["pointermove", { pointerId: 1 }],
  ];
  for (const [type, init] of ends) {
    doc.pointer("pointerdown", { pointerId: 1, buttons: 1 }, node);
    doc.pointer("pointermove", { pointerId: 1, buttons: 1 });
    // A button disabled during the hold may receive no pointerup in some browsers.
    node.disabled = type === "pointermove";
    doc.pointer(type, init);
    node.disabled = false;
    assert.deepEqual(take(), ["p down", "p up"], type);
    assert.equal(node.dataset.held, undefined);
  }
  doc.pointer("pointerdown", { pointerId: 2, buttons: 1 }, node);
  assert.equal(node.dataset.held, "");
  unbind();
  assert.deepEqual(take(), ["p down", "p up"]);
});

test("a hold-only control holds with Enter or Space, and an assistive click toggles it", () => {
  const { view, doc, button, take } = fakePage();
  const control = button("t", { key: "t", gamepad: 2, run: undefined });
  const node = control.button as unknown as FakeButton;
  const unbind = bindControls([control]);
  for (const key of ["Enter", " "]) {
    assert(doc.key("keydown", key, {}, node), "The helper replaces native activation");
    assert(doc.key("keydown", key, { repeat: true }, node));
    assert(doc.key("keyup", key, {}, node));
    node.click();
    assert.deepEqual(take(), ["t down", "t up", "t down"]);
    node.click();
    assert.deepEqual(take(), ["t up"]);
  }
  doc.key("keydown", "Enter", {}, node);
  node.dispatchEvent(new Event("blur"));
  doc.key("keyup", "Enter", {}, node);
  assert.deepEqual(take(), ["t down", "t up"]);
  // A modifier pressed during the hold does not keep it.
  for (const modifier of ["ctrlKey", "altKey", "metaKey"]) {
    doc.key("keydown", "Enter", { code: "Enter" }, node);
    assert(doc.key("keyup", "Enter", { code: "Enter", [modifier]: true }, node));
    assert.deepEqual(take(), ["t down", "t up"], modifier);
  }
  // A hold callback can disable the focused control, so its keyup reaches the document.
  doc.key("keydown", " ", { code: "Space" }, node);
  doc.key("keyup", " ", { code: "Space" });
  assert.deepEqual(take(), ["t down", "t up"]);
  // With a modifier, Enter and Space neither hold nor activate natively, so no click can toggle a hold.
  for (const modifier of ["ctrlKey", "altKey", "metaKey"]) {
    for (const key of ["Enter", " "]) {
      assert(doc.key("keydown", key, { [modifier]: true }, node), modifier);
      assert(doc.key("keyup", key, { [modifier]: true }, node), modifier);
    }
  }
  assert.deepEqual(take(), []);
  // A pointer click and the helper's own clicks for shortcuts and gamepads only hold.
  node.click(1);
  doc.key("keydown", "t");
  doc.key("keyup", "t");
  view.connect(0);
  view.pad(0, 2, true);
  view.pad(0, 2, false);
  assert.deepEqual(take(), ["t down", "t up", "t down", "t up"]);
  node.click();
  unbind();
  assert.deepEqual(take(), ["t down", "t up"]);
  node.click();
  assert.deepEqual(take(), []);
});

test("an assistive hold ends at the next press or poll after its control becomes unavailable", () => {
  const { view, doc, button, take } = fakePage();
  const control = button("t", { gamepad: 2, run: undefined });
  const other = button("x", { key: "x", hold: undefined });
  const node = control.button as unknown as FakeButton;
  const unbind = bindControls([control, other]);
  view.connect(0);
  const ends: [string, () => void, () => void][] = [
    ["disabled", () => (node.disabled = true), () => doc.key("keydown", "q")],
    ["removed", () => (node.isConnected = false), () => doc.pointer("pointerdown", { pointerId: 1 })],
    ["hidden", () => (node.shown = false), () => view.frame()],
    ["press", () => (node.disabled = true), () => doc.key("keydown", "x")],
  ];
  for (const [label, change, next] of ends) {
    node.click();
    view.frame();
    assert.deepEqual(take(), ["t down"], label);
    change();
    next();
    assert.equal(take()[0], "t up", label);
    Object.assign(node, { disabled: false, isConnected: true, shown: true });
  }
  unbind();
  assert.deepEqual(take(), []);
});

test("with focus outside every modal, one open modal accepts only its own controls", () => {
  const { doc, button, take } = fakePage();
  const outside = button("out", { key: "o", hold: undefined });
  const inside = button("in", { key: "i", hold: undefined });
  const lower = {};
  (inside.button as unknown as FakeButton).dialog = lower;
  const unbind = bindControls([outside, inside]);
  const press = () => {
    doc.key("keydown", "o");
    doc.key("keydown", "i");
  };
  press();
  assert.deepEqual(take(), ["out", "in"]);
  doc.modals = [lower];
  press();
  assert.deepEqual(take(), ["in"]);
  // Focus cannot show which of two stacked modals is on top, so both block every control.
  doc.modals = [lower, {}];
  press();
  assert.deepEqual(take(), []);
  unbind();
});

test("canvas grid covers non-square boards and bars clamp finite fractions", () => {
  const calls: number[][] = [];
  const context = {
    save() {},
    restore() {},
    fillRect(...args: number[]) {
      calls.push(args);
    },
  };
  const art = canvas2d({ width: 90, height: 40, getContext: () => context } as unknown as HTMLCanvasElement);
  const cells: number[][] = [];
  art.grid(3, 2, ({ column, row, x, y, width, height }) => cells.push([column, row, x, y, width, height]));
  assert.equal(cells.length, 6);
  assert.deepEqual(cells[0], [0, 0, 0, 0, 30, 20]);
  assert.deepEqual(cells[3], [0, 1, 0, 20, 30, 20]);
  assert.deepEqual(cells[5], [2, 1, 60, 20, 30, 20]);
  assert.throws(() => art.grid(0, 1, () => {}), RangeError);
  assert.throws(() => art.grid(2, 1.5, () => {}), RangeError);
  const box = { x: 2, y: 5, width: 80, height: 10 };
  for (const fraction of [-1, 0.25, 2]) art.bar(box, fraction, "red", "blue");
  assert.deepEqual(
    calls.map(call => call[2]),
    [80, 0, 80, 20, 80, 80],
  );
  assert.throws(() => art.bar(box, Number.NaN, "red", "blue"), RangeError);
  assert.throws(() => canvas2d({ getContext: () => null } as unknown as HTMLCanvasElement), /2D canvas/);
});
