import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import {
  bindControls,
  bindLook,
  bindMovement,
  bindTiles,
  canvas2d,
  type Control,
  follow,
  frameAt,
  observeCanvas,
  scoreboard,
  type Tile,
} from "../src/client/ui.ts";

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
  // A name from the room comes first, then the fixed name.
  show(pair, { scores, turn: 0, names: ["<b>Ana</b>", null] });
  assert.equal(root.text, "<b>Ana</b> 3Sky (you) 9");
  assert.equal(status.text, "<b>Ana</b>’s turn");
  show(pair, { scores, names: undefined });
  assert.equal(root.text, "Coral 3Sky (you) 9");
  assert.equal(status.text, "Playing");
  assert.throws(() => show(pair, { scores, names: ["Ana"] }), RangeError);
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
  for (const code of ["", "Key F", "Enter", "NumpadEnter", "Tab", "ControlLeft", "AltRight", "MetaLeft"]) {
    assert.throws(
      () => bindControls([{ button: action.button, codes: [code], run() {} }]),
      /unique key codes/,
    );
  }
  for (const codes of ["Space", [1], [null], {}] as unknown as string[][]) {
    assert.throws(() => bindControls([{ button: action.button, codes, run() {} }]), /key codes/);
  }
  const jump = { button: {} as HTMLButtonElement, codes: ["Space"], run() {} };
  assert.throws(() => bindControls([jump, { ...jump, button: {} as HTMLButtonElement }]), /unique key codes/);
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
  pads: {
    index: number;
    connected: boolean;
    mapping: string;
    axes: number[];
    buttons: { pressed: boolean }[];
  }[] = [];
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
    const pad = {
      index,
      connected: true,
      mapping: "standard",
      axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false })),
    };
    this.pads[index] = pad;
    this.dispatchEvent(Object.assign(new Event("gamepadconnected"), { gamepad: pad }));
  }
  disconnect(index: number) {
    const pad = this.pads[index];
    assert(pad);
    pad.connected = false;
    this.dispatchEvent(Object.assign(new Event("gamepaddisconnected"), { gamepad: pad }));
  }
  /** Move the left stick. */
  tilt(x: number, y: number, index = 0) {
    const pad = this.pads[index];
    assert(pad);
    pad.axes = [x, y, 0, 0];
  }
  /** Move the right stick. */
  aim(x: number, y: number, index = 0) {
    const pad = this.pads[index];
    assert(pad);
    pad.axes = [0, 0, x, y];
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
  /** Dispatch a pointer event and report whether the helper prevented its default action. */
  pointer(type: string, init: Record<string, unknown>, target: EventTarget = this) {
    const event = Object.assign(new Event(type, { cancelable: true }), { button: 0, buttons: 0, ...init });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }
}

class FakeButton extends EventTarget {
  nodeType = 1;
  isConnected = true;
  disabled = false;
  shown = true;
  /** The modal dialog that contains this button. */
  dialog: object | null = null;
  /** The shadow root around this button. */
  root: object | null = null;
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
    return this.root ?? this.ownerDocument;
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

test("CSS that hides a button turns off its gamepad press, unless the control has codes", () => {
  const { view, button, take } = fakePage();
  const plain = button("plain", { gamepad: 1, hold: undefined });
  const coded = button("coded", { gamepad: 0, codes: ["Space"], hold: undefined });
  const node = coded.button as unknown as FakeButton;
  (plain.button as unknown as FakeButton).shown = node.shown = false;
  const unbind = bindControls([plain, coded]);
  view.connect(0);
  const press = () => {
    for (const index of [0, 1]) {
      view.pad(0, index, true);
      view.pad(0, index, false);
    }
  };
  press();
  assert.deepEqual(take(), ["coded"]);
  node.disabled = true;
  press();
  assert.deepEqual(take(), []);
  unbind();
});

test("a button in a closed dialog or an unusable shadow host leaves its codes and gamepad to others", () => {
  for (const blocker of ["[hidden]", "[inert]", "dialog:not([open])"]) {
    const { view, doc, button, take } = fakePage();
    const first = button("first", { gamepad: 0, codes: ["Space"], hold: undefined });
    const node = first.button as unknown as FakeButton;
    const closest = (selector: string) => (selector.split(", ").includes(blocker) ? {} : null);
    node.root = { host: { closest, getRootNode: () => doc } };
    const bindings = [first, button("second", { gamepad: 0, codes: ["Space"], hold: undefined })].map(
      control => bindControls([control]),
    );
    view.connect(0);
    const press = () => {
      view.pad(0, 0, true);
      view.pad(0, 0, false);
      doc.key("keydown", " ", { code: "Space" });
      doc.key("keyup", " ", { code: "Space" });
      return take();
    };
    assert.deepEqual(press(), ["second", "second"], blocker);
    // CSS alone does not turn the first control off.
    node.root = null;
    node.shown = false;
    assert.deepEqual(press(), ["first", "first"], blocker);
    for (const unbind of bindings) unbind();
  }
});

test("a modal dialog ends a gamepad hold behind it, and the button must rise before it counts", () => {
  const { view, doc, button, take } = fakePage();
  const lower = {};
  const outside = button("out", { gamepad: 0, run: undefined });
  const inside = button("in", { gamepad: 1, run: undefined });
  (inside.button as unknown as FakeButton).dialog = lower;
  const unbind = bindControls([outside, inside]);
  view.connect(0);
  view.pad(0, 0, true);
  view.pad(0, 1, true);
  assert.deepEqual(take(), ["out down", "in down"]);
  doc.modals = [lower];
  view.frame();
  view.frame();
  assert.deepEqual(take(), ["out up"], "The control in the dialog keeps its hold");
  doc.modals = [];
  view.frame();
  assert.deepEqual(take(), [], "Still pressed after the dialog");
  view.pad(0, 0, false);
  view.pad(0, 0, true);
  assert.deepEqual(take(), ["out down"]);
  unbind();
});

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

test("key codes hold a control by position, with Shift and while CSS hides the button", () => {
  const { view, doc, button, take } = fakePage();
  const sprint = button("s", { codes: ["ShiftLeft", "ShiftRight"], run: undefined });
  const jump = button("j", { codes: ["Space", "KeyJ"], key: "j" });
  const nodes = [sprint, jump].map(control => control.button as unknown as FakeButton);
  const unbind = bindControls([sprint, jump]);
  assert.deepEqual(
    nodes.map(node => node.getAttribute("aria-keyshortcuts")),
    [null, "j"],
  );
  const shift = { shiftKey: true };
  // One Shift release keeps the hold of the other Shift key. Space still works.
  assert(doc.key("keydown", "Shift", { code: "ShiftLeft", ...shift }));
  assert(doc.key("keydown", "Shift", { code: "ShiftRight", ...shift }));
  doc.key("keyup", "Shift", { code: "ShiftLeft", ...shift });
  assert.deepEqual(take(), ["s down"]);
  assert(doc.key("keydown", " ", { code: "Space", ...shift }));
  assert(doc.key("keydown", " ", { code: "Space", ...shift, repeat: true }), "A repeat must not scroll");
  doc.key("keyup", " ", { code: "Space", ...shift });
  doc.key("keyup", "Shift", { code: "ShiftRight" });
  assert.deepEqual(take(), ["j down", "j", "j up", "s up"]);
  // A key that matches both `key` and `codes` counts once.
  doc.key("keydown", "j", { code: "KeyJ" });
  doc.key("keyup", "j", { code: "KeyJ" });
  assert.deepEqual(take(), ["j down", "j", "j up"]);
  // The position counts, not the letter. The letter still needs a visible button.
  for (const node of nodes) node.shown = false;
  assert(doc.key("keydown", "h", { code: "KeyJ" }));
  doc.key("keyup", "h", { code: "KeyJ" });
  assert.deepEqual(take(), ["j down", "j", "j up"]);
  assert.equal(doc.key("keydown", "j", { code: "KeyC" }), false);
  for (const node of nodes) node.disabled = true;
  assert.equal(doc.key("keydown", " ", { code: "Space" }), false);
  for (const node of nodes) node.disabled = false;
  doc.modals = [{}];
  assert.equal(doc.key("keydown", " ", { code: "Space" }), false);
  doc.modals = [];
  assert.deepEqual(take(), []);
  for (const end of [
    () => view.dispatchEvent(new Event("blur")),
    () => doc.key("keydown", "Meta", { code: "MetaLeft", metaKey: true }),
    unbind,
  ]) {
    doc.key("keydown", " ", { code: "Space" });
    end();
    assert.deepEqual(take(), ["j down", "j", "j up"]);
    doc.key("keyup", " ", { code: "Space" });
    assert.deepEqual(take(), []);
  }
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

test("a long touch keeps its hold and stops the context menu on the held button", () => {
  const { view, doc, button, take } = fakePage();
  const control = button("t");
  const other = button("m");
  const node = control.button as unknown as FakeButton;
  const mouse = other.button as unknown as FakeButton;
  const unbind = bindControls([control, other]);
  // The document sees the menu first. Its event path can hide the button, as in a closed shadow root.
  const menu = (pointerType: string | undefined, target?: FakeButton) => {
    const init = { pointerType, button: -1 };
    const stopped = doc.pointer("contextmenu", init);
    return target ? doc.pointer("contextmenu", init, target) : stopped;
  };
  const ends: [string, () => void][] = [
    ["pointerup", () => doc.pointer("pointerup", { pointerId: 1 })],
    ["pointercancel", () => doc.pointer("pointercancel", { pointerId: 1 })],
    ["lostpointercapture", () => doc.pointer("lostpointercapture", { pointerId: 1 })],
    ["no buttons", () => doc.pointer("pointermove", { pointerId: 1 })],
    ["blur", () => view.dispatchEvent(new Event("blur"))],
    ["pagehide", () => view.dispatchEvent(new Event("pagehide"))],
    [
      "hidden page",
      () => {
        doc.visibilityState = "hidden";
        doc.dispatchEvent(new Event("visibilitychange"));
        doc.visibilityState = "visible";
      },
    ],
    ["mouse right-click", () => assert.equal(menu("mouse", node), false)],
  ];
  for (const pointerType of ["touch", "pen"]) {
    for (const [label, end] of ends) {
      doc.pointer("pointerdown", { pointerId: 1, pointerType, buttons: 1 }, node);
      assert.equal(menu(pointerType, node), true, "A menu on the held button must not open");
      // Some browsers send a MouseEvent, which has no pointer type.
      assert.equal(menu(undefined, node), true);
      assert.equal(menu("touch"), false, "A second finger elsewhere can open its menu");
      assert.equal(menu("touch", mouse), false, "A button without a hold keeps its menu");
      assert.deepEqual(take(), ["t down"], label);
      assert.equal(node.dataset.held, "");
      end();
      assert.deepEqual(take(), ["t up"], label);
      assert.equal(menu("touch", node), false, "The menu works again after the hold");
    }
  }
  // A menu ends a mouse hold but leaves the touch hold of another button.
  doc.pointer("pointerdown", { pointerId: 1, pointerType: "touch", buttons: 1 }, node);
  doc.pointer("pointerdown", { pointerId: 2, pointerType: "mouse", buttons: 1 }, mouse);
  menu("touch");
  assert.deepEqual(take(), ["t down", "m down", "m up"]);
  unbind();
  assert.deepEqual(take(), ["t up"]);
  assert.equal(menu("touch", node), false);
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

const rest = { x: 0, y: 0 };
const north = { x: 0, y: -1 };
const south = { x: 0, y: 1 };
const west = { x: -1, y: 0 };
const east = { x: 1, y: 0 };

function movementPage(options: { keys?: "both" | "arrows" | "wasd"; deadZone?: number } = {}) {
  const view = new FakeWindow();
  const doc = view.document;
  const nodes = {
    up: new FakeButton(doc),
    down: new FakeButton(doc),
    left: new FakeButton(doc),
    right: new FakeButton(doc),
  };
  const buttons = nodes as unknown as Record<keyof typeof nodes, HTMLButtonElement>;
  const movement = bindMovement({ ...buttons, ...options });
  const down = (code: string, init = {}) => doc.key("keydown", code, { code, ...init });
  const up = (code: string) => doc.key("keyup", code, { code });
  const tap = (code: string, init = {}) => {
    down(code, init);
    up(code);
  };
  return { view, doc, nodes, buttons, movement, down, up, tap };
}

test("movement keeps a tap until one read, and the last of two opposite taps wins", () => {
  const { movement, tap, nodes, doc } = movementPage();
  assert.deepEqual(movement.read(), rest);
  for (const [code, expected] of [
    ["KeyW", north],
    ["ArrowUp", north],
    ["KeyS", south],
    ["ArrowDown", south],
    ["KeyA", west],
    ["ArrowLeft", west],
    ["KeyD", east],
    ["ArrowRight", east],
  ] as const) {
    tap(code);
    assert.deepEqual(movement.read(), expected, code);
    assert.deepEqual(movement.read(), rest, code + " is consumed");
  }
  tap("KeyA");
  tap("KeyD");
  assert.deepEqual(movement.read(), east);
  tap("KeyD");
  tap("KeyA");
  assert.deepEqual(movement.read(), west);
  // Taps on both axes give one diagonal of length 1, from any device.
  tap("KeyW");
  doc.pointer("pointerdown", { pointerId: 1, buttons: 1 }, nodes.right);
  doc.pointer("pointerup", { pointerId: 1 });
  const { x, y } = movement.read();
  assert.equal(x, -y);
  assert(x > 0 && Math.abs(Math.hypot(x, y) - 1) < 1e-12);
  assert.deepEqual(movement.read(), rest);
});

test("a held direction wins over a tap on its axis, and opposite held directions cancel", () => {
  const { movement, down, up, tap } = movementPage();
  assert(down("KeyD"), "Movement keys must not scroll the page");
  tap("KeyA");
  assert.deepEqual(movement.read(), east);
  assert.deepEqual(movement.read(), east);
  down("ArrowLeft");
  assert.deepEqual(movement.read(), rest);
  up("KeyD");
  assert.deepEqual(movement.read(), west);
  // Two keys hold one direction until both are up.
  down("KeyA");
  up("ArrowLeft");
  assert.deepEqual(movement.read(), west);
  up("KeyA");
  assert.deepEqual(movement.read(), rest);
});

test("movement keys follow the chosen layout and ignore guarded input", () => {
  for (const [keys, on, off] of [
    ["arrows", "ArrowUp", "KeyW"],
    ["wasd", "KeyW", "ArrowUp"],
  ] as const) {
    const { movement, tap, down } = movementPage({ keys });
    assert.equal(down(off), false);
    assert.deepEqual(movement.read(), rest);
    tap(on);
    assert.deepEqual(movement.read(), north);
  }
  const { movement, nodes, doc, tap, down } = movementPage();
  const field = { nodeType: 1, closest: (selector: string) => (selector.includes("input") ? {} : null) };
  const editor = { nodeType: 1, isContentEditable: true, closest: () => null };
  for (const init of [
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { isComposing: true },
    { repeat: true },
    { composedPath: () => [field] },
    { composedPath: () => [editor] },
  ]) {
    tap("KeyW", init);
    assert.deepEqual(movement.read(), rest, Object.keys(init)[0]);
  }
  // Shift often means sprint, so it must not block an arrow key.
  tap("ArrowUp", { shiftKey: true });
  assert.deepEqual(movement.read(), north);
  // Desktop pages hide touch buttons with CSS. Their keys still work.
  nodes.up.shown = false;
  tap("KeyW");
  assert.deepEqual(movement.read(), north);
  nodes.up.disabled = true;
  assert.equal(down("KeyW"), false);
  assert.deepEqual(movement.read(), rest);
  nodes.up.disabled = false;
  doc.modals = [{}];
  tap("KeyW");
  assert.deepEqual(movement.read(), rest);
});

test("blur, a hidden page, pagehide and clear drop held input, taps and the stick", () => {
  const { view, doc, nodes, movement, down, up, tap } = movementPage();
  view.connect(0);
  const hide = () => {
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    assert.deepEqual(movement.read(), rest);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  for (const drop of [
    () => view.dispatchEvent(new Event("blur")),
    () => view.dispatchEvent(new Event("pagehide")),
    hide,
    () => movement.clear(),
  ]) {
    tap("KeyW");
    down("KeyA");
    doc.pointer("pointerdown", { pointerId: 1, buttons: 1 }, nodes.down);
    view.tilt(1, 0);
    drop();
    assert.deepEqual(movement.read(), rest);
    down("KeyA", { repeat: true });
    assert.deepEqual(movement.read(), rest, "A key still down must rise first");
    view.tilt(0, 0);
    assert.deepEqual(movement.read(), rest);
    view.tilt(1, 0);
    assert.deepEqual(movement.read(), east);
    view.tilt(0, 0);
    up("KeyA");
    tap("KeyA");
    assert.deepEqual(movement.read(), west);
  }
  // Command ends key holds, because macOS sends no keyup for them.
  down("KeyD");
  movement.read();
  doc.key("keydown", "Meta", { metaKey: true });
  assert.deepEqual(movement.read(), rest);
  up("KeyD");
  // It also drops a tap that no read has seen.
  down("KeyD");
  doc.key("keydown", "Meta", { metaKey: true });
  assert.deepEqual(movement.read(), rest);
});

test("a dialog or a disabled button ends held movement and pending taps before the key rises", () => {
  const { doc, nodes, movement, down, up, tap } = movementPage();
  for (const [block, allow] of [
    [() => (doc.modals = [{}]), () => (doc.modals = [])],
    [() => (nodes.up.disabled = true), () => (nodes.up.disabled = false)],
  ] as const) {
    down("KeyW");
    assert.deepEqual(movement.read(), north);
    block();
    assert.deepEqual(movement.read(), rest);
    allow();
    assert.deepEqual(movement.read(), rest, "The key must rise first");
    up("KeyW");
    tap("KeyW");
    block();
    assert.deepEqual(movement.read(), rest);
    allow();
    assert.deepEqual(movement.read(), rest);
    down("KeyW");
    assert.deepEqual(movement.read(), north);
    up("KeyW");
  }
  // Another direction keeps its hold.
  down("KeyW");
  down("KeyD");
  nodes.up.disabled = true;
  assert.deepEqual(movement.read(), east);
});

test("a stick that centres while a key wins counts at its next push", () => {
  const { view, movement, down, up } = movementPage();
  view.connect(0);
  view.tilt(1, 0);
  movement.clear();
  down("KeyW");
  view.tilt(0, 0);
  assert.deepEqual(movement.read(), north);
  view.tilt(1, 0);
  up("KeyW");
  // The hold ended after its tap was read.
  assert.deepEqual(movement.read(), east);
});

// These tests use a fake navigator.getGamepads. They do not cover a physical gamepad.
test("the left stick moves outside the dead zone, and keys win over it", () => {
  const { view, doc, nodes, movement, down, up } = movementPage();
  view.connect(0);
  view.connect(1);
  for (const [x, y, expected] of [
    [0.2, 0, rest],
    [0.12, 0.12, rest],
    [-0, -0, rest],
    [Number.NaN, 0.5, { x: 0, y: 0.5 }],
    [0.3, -0.4, { x: 0.3, y: -0.4 }],
    [-1, 0, west],
  ] as const) {
    view.tilt(x, y);
    assert.deepEqual(movement.read(), expected, `${x}, ${y}`);
  }
  view.tilt(1, 1);
  const corner = movement.read();
  assert(Math.abs(Math.hypot(corner.x, corner.y) - 1) < 1e-12);
  // Keys win as a whole, even when opposite keys cancel.
  view.tilt(1, 0);
  down("KeyW");
  assert.deepEqual(movement.read(), north);
  down("KeyS");
  assert.deepEqual(movement.read(), rest);
  up("KeyW");
  up("KeyS");
  assert.deepEqual(movement.read(), east);
  // A disabled button turns off only its side of the stick.
  nodes.right.disabled = true;
  view.tilt(0.6, 0.6);
  assert.deepEqual(movement.read(), { x: 0, y: 0.6 });
  nodes.right.disabled = false;
  // The page needs focus. After a dialog, the stick must return to its centre.
  doc.focused = false;
  assert.deepEqual(movement.read(), rest);
  doc.focused = true;
  view.dispatchEvent(new Event("focus"));
  assert.deepEqual(movement.read(), rest);
  view.tilt(0, 0);
  movement.read();
  view.tilt(0, 1);
  assert.deepEqual(movement.read(), south);
  doc.modals = [{}];
  assert.deepEqual(movement.read(), rest);
  doc.modals = [];
  assert.deepEqual(movement.read(), rest);
  view.tilt(0, 0);
  movement.read();
  view.tilt(0, 1);
  assert.deepEqual(movement.read(), south);
  // Only the first connected standard gamepad counts.
  view.tilt(-1, 0, 1);
  assert.deepEqual(movement.read(), south);
  const [first] = view.pads;
  assert(first);
  first.mapping = "";
  assert.deepEqual(movement.read(), west);
  view.disconnect(1);
  assert.deepEqual(movement.read(), rest);
  view.navigator.getGamepads = () => {
    throw new Error("Blocked by a permissions policy");
  };
  assert.deepEqual(movement.read(), rest);
});

test("a stick already pushed at binding must return to its centre", () => {
  const { view, buttons, movement } = movementPage();
  view.connect(0);
  view.tilt(0.1, 0);
  assert.deepEqual(movement.read(), rest);
  movement.unbind();
  const exact = bindMovement({ ...buttons, deadZone: 0 });
  assert.deepEqual(exact.read(), rest);
  view.tilt(0, 0);
  assert.deepEqual(exact.read(), rest);
  view.tilt(0.1, 0);
  assert.deepEqual(exact.read(), { x: 0.1, y: 0 });
});

test("movement rejects bad options and shared buttons, and unbind stops every source", () => {
  const { view, buttons, movement, down } = movementPage();
  assert.throws(() => bindMovement(buttons), /Unbind this button/);
  view.connect(0);
  down("KeyW");
  view.tilt(1, 0);
  movement.unbind();
  assert.deepEqual(movement.read(), rest);
  assert.equal(down("KeyW"), false);
  assert.deepEqual(movement.read(), rest);
  for (const deadZone of [-0.1, 1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => bindMovement({ ...buttons, deadZone }), RangeError);
  }
  // @ts-expect-error Only the named layouts exist.
  assert.throws(() => bindMovement({ ...buttons, keys: "ijkl" }), RangeError);
  assert.throws(() => bindMovement({ ...buttons, down: buttons.up }), /distinct buttons/);
  // A rejected call binds nothing.
  bindMovement(buttons).unbind();
});

class FakeCanvas extends FakeButton {
  captured: number[] = [];
  setPointerCapture(id: number) {
    this.captured.push(id);
  }
}

function lookPage(options?: Parameters<typeof bindLook>[2]) {
  const view = new FakeWindow();
  const doc = view.document;
  const canvas = new FakeCanvas(doc);
  const log: [string, ...number[]][] = [];
  // Round here, so the checks can use plain numbers.
  const round = (n: number) => Math.round(n * 1e6) / 1e6 + 0;
  const target = canvas as unknown as HTMLCanvasElement;
  const camera = {
    look: (dx: number, dy: number) => log.push(["look", round(dx), round(dy)]),
    zoom: (steps: number) => log.push(["zoom", round(steps)]),
  };
  const look = bindLook(target, camera, options);
  const touch = (type: string, pointerId: number, x = 0, y = 0, init = {}) => {
    const at = { pointerId, clientX: x, clientY: y, pointerType: "touch", buttons: 1, ...init };
    // The release of a pointer reaches the document. The other events reach the canvas.
    return doc.pointer("pointer" + type, at, ["up", "cancel"].includes(type) ? doc : canvas);
  };
  const key = (type: "down" | "up", code: string, init = {}) =>
    doc.key("key" + type, code, { code, ...init });
  const take = () => log.splice(0);
  return { view, doc, canvas, target, camera, look, touch, key, take };
}

test("one pointer turns, two pointers only zoom, and either finger continues without a jump", () => {
  const { canvas, touch, take } = lookPage();
  touch("move", 1, 50, 50);
  assert.deepEqual(take(), [], "Hover");
  touch("down", 1, 100, 100);
  touch("move", 1, 110, 95);
  assert.deepEqual(take(), [["look", -0.06, -0.03]]);
  for (const [first, last] of [
    [1, 2],
    [2, 1],
  ] as const) {
    touch("down", first, 100, 100);
    touch("down", last, 200, 100);
    // A third finger does nothing, also after another finger lifts.
    touch("down", 3, 150, 300);
    touch("move", 3, 10, 10);
    touch("move", last, 240, 100);
    touch("move", first, 120, 100);
    assert.deepEqual(take(), [
      ["zoom", -2],
      ["zoom", 1],
    ]);
    touch("up", first);
    touch("move", 3, 400, 400);
    touch("move", first, 300, 300);
    assert.deepEqual(take(), []);
    touch("move", last, 230, 110);
    assert.deepEqual(take(), [["look", 0.06, 0.06]]);
    touch("up", last);
    touch("up", 3);
    touch("move", last, 0, 0);
    assert.deepEqual(take(), []);
  }
  assert.deepEqual(canvas.captured, [1, 1, 2, 2, 1]);
});

test("a cancelled, lost or released pointer stops, and the menu ends only a mouse drag", () => {
  const { doc, canvas, touch, take } = lookPage();
  const ends: [string, () => unknown][] = [
    ["cancel", () => touch("cancel", 1)],
    ["lost capture", () => doc.pointer("lostpointercapture", { pointerId: 1 })],
    ["no buttons", () => touch("move", 1, 5, 5, { buttons: 0 })],
  ];
  for (const [label, end] of ends) {
    touch("down", 1);
    end();
    touch("move", 1, 90, 90);
    assert.deepEqual(take(), [], label);
  }
  const mouse = { pointerType: "mouse" };
  touch("down", 1, 0, 0, { ...mouse, button: 2, buttons: 2 });
  touch("move", 1, 90, 90, { ...mouse, buttons: 2 });
  assert.deepEqual(take(), [], "Secondary button");
  assert.equal(doc.pointer("contextmenu", {}, canvas), false, "The menu opens when nothing is held");
  // Another button keeps the pointer active after the primary one rises.
  touch("down", 1, 0, 0, mouse);
  touch("move", 1, 10, 0, { ...mouse, buttons: 5 });
  assert.deepEqual(take(), [["look", -0.06, 0]]);
  touch("move", 1, 20, 0, { ...mouse, buttons: 4 });
  touch("move", 1, 30, 0, { ...mouse, buttons: 4 });
  assert.deepEqual(take(), [], "Primary button up, middle button down");
  touch("up", 1);
  touch("down", 1, 0, 0, mouse);
  assert.equal(doc.pointer("contextmenu", {}, canvas), false);
  touch("move", 1, 90, 90, mouse);
  assert.deepEqual(take(), [], "Mouse menu");
  touch("down", 1);
  assert.equal(doc.pointer("contextmenu", {}, canvas), true, "A long touch opens no menu");
  touch("move", 1, 10, 0);
  assert.deepEqual(take(), [["look", -0.06, 0]]);
});

test("the wheel zooms one step per event and never scrolls the page", () => {
  const { doc, canvas, take } = lookPage();
  for (const [deltaY, expected] of [
    [240, [["zoom", 1]]],
    [-3, [["zoom", -1]]],
    [0, []],
  ] as const) {
    assert.equal(doc.pointer("wheel", { deltaY }, canvas), true);
    assert.deepEqual(take(), expected);
  }
});

test("update turns with keys and the right stick at a speed that does not depend on the frame rate", () => {
  const { view, look, key, take } = lookPage();
  view.connect(0);
  look.update(0.05);
  assert.deepEqual(take(), [], "At rest");
  assert.equal(key("down", "KeyQ"), true);
  look.update(0.05);
  look.update(0.1);
  // A pause counts as 0.1 seconds. A time that is not positive turns nothing.
  look.update(30);
  for (const seconds of [0, -1, Number.NaN]) look.update(seconds);
  assert.deepEqual(take(), [
    ["look", 0.1, 0],
    ["look", 0.2, 0],
    ["look", 0.2, 0],
  ]);
  key("down", "KeyE");
  look.update(0.1);
  assert.deepEqual(take(), [["look", 0, 0]], "Opposite keys");
  key("up", "KeyQ");
  look.update(0.1);
  key("up", "KeyE");
  look.update(0.1);
  assert.deepEqual(take(), [["look", -0.2, 0]]);
  // A tap between two slow frames still turns once.
  key("down", "KeyE", { shiftKey: true });
  key("up", "KeyE");
  look.update(0);
  look.update(0.1);
  look.update(0.1);
  assert.deepEqual(take(), [["look", -0.2, 0]]);
  view.aim(0.5, -0.25);
  look.update(0.1);
  view.aim(0.1, 0.1);
  look.update(0.1);
  view.tilt(1, 1);
  look.update(0.1);
  assert.deepEqual(take(), [["look", -0.1, -0.05]], "Dead zone and left stick");
  view.aim(1, 1);
  key("down", "KeyQ");
  look.update(0.1);
  assert.deepEqual(take(), [["look", 0.2, 0.141421]], "The key wins on its axis");
});

test("look keys ignore guarded input and stop on Command", () => {
  const { doc, look, key, take } = lookPage();
  const field = { nodeType: 1, closest: (selector: string) => (selector.includes("input") ? {} : null) };
  for (const init of [
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { isComposing: true },
    { composedPath: () => [field] },
  ]) {
    assert.equal(key("down", "KeyQ", init), false);
    look.update(0.1);
    assert.deepEqual(take(), [], Object.keys(init)[0]);
  }
  // A repeat keeps the browser away but starts nothing.
  assert.equal(key("down", "KeyQ", { repeat: true }), true);
  for (const type of ["keydown", "keyup"]) {
    key("down", "KeyQ");
    doc.key(type, "Meta", { metaKey: type === "keydown" });
    look.update(0.1);
    assert.deepEqual(take(), [], type);
  }
});

test("blur, a hidden page, pagehide, a dialog and clear drop every look input until its release", () => {
  const { view, doc, look, touch, key, take } = lookPage();
  view.connect(0);
  const during = (change: () => void, undo: () => void) => () => {
    change();
    look.update(0.1);
    undo();
  };
  const show = (state: string) => () => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  const open = () => {
    doc.modals = [{}];
  };
  const close = () => {
    doc.modals = [];
  };
  const drops: [string, () => void][] = [
    ["blur", () => view.dispatchEvent(new Event("blur"))],
    ["pagehide", () => view.dispatchEvent(new Event("pagehide"))],
    ["hidden", during(show("hidden"), show("visible"))],
    ["dialog", during(open, close)],
    [
      "dialog before a move",
      () => {
        open();
        touch("move", 1, 50, 50);
        close();
      },
    ],
    ["clear", () => look.clear()],
  ];
  for (const [label, drop] of drops) {
    touch("down", 1);
    touch("down", 2, 100, 0);
    key("down", "KeyQ");
    view.aim(1, 0);
    drop();
    key("down", "KeyQ", { repeat: true });
    touch("move", 1, 40, 40);
    look.update(0.1);
    assert.deepEqual(take(), [], label);
    for (const id of [1, 2]) touch("up", id);
    key("up", "KeyQ");
    view.aim(0, 0);
    look.update(0.1);
    view.aim(1, 0);
    look.update(0.1);
    view.aim(0, 0);
    key("down", "KeyQ");
    look.update(0.1);
    key("up", "KeyQ");
    touch("down", 1);
    touch("move", 1, 10, 0);
    touch("up", 1);
    assert.deepEqual(
      take(),
      [
        ["look", -0.2, 0],
        ["look", 0.2, 0],
        ["look", -0.06, 0],
      ],
      label + ", then new input",
    );
  }
  // A key pressed behind a dialog does not count after it closes.
  open();
  assert.equal(key("down", "KeyQ"), false);
  close();
  look.update(0.1);
  assert.deepEqual(take(), []);
});

test("look options change the keys and speeds, bad options throw, and unbind stops every source", () => {
  const { view, doc, canvas, target, camera, look, touch, key, take } = lookPage({
    keys: ["Comma", "Period"],
    radiansPerPixel: 0.01,
    radiansPerSecond: 4,
    deadZone: 0.6,
  });
  view.connect(0);
  assert.equal(key("down", "KeyQ"), false);
  view.aim(0.5, 0);
  look.update(0.1);
  assert.deepEqual(take(), []);
  key("down", "Comma");
  look.update(0.1);
  touch("down", 1);
  touch("move", 1, 10, 0);
  assert.deepEqual(take(), [
    ["look", 0.4, 0],
    ["look", -0.1, 0],
  ]);
  view.aim(1, 0);
  look.unbind();
  look.update(0.1);
  touch("move", 1, 90, 0);
  touch("down", 2);
  touch("move", 2, 90, 0);
  assert.equal(key("down", "Comma"), false);
  assert.equal(doc.pointer("wheel", { deltaY: 1 }, canvas), false);
  look.update(0.1);
  assert.deepEqual(take(), []);
  for (const options of [
    { keys: ["KeyQ", "KeyQ"] },
    { keys: ["KeyQ"] },
    { keys: ["KeyQ", "Tab"] },
    { deadZone: 1 },
    { radiansPerPixel: Number.NaN },
    { radiansPerSecond: -1 },
  ] as Parameters<typeof bindLook>[2][]) {
    assert.throws(() => bindLook(target, camera, options), RangeError);
  }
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

test("clips select frames at exact time boundaries and hold or loop at the end", () => {
  const clip = { frames: [4, 5, 6], fps: 10 };
  const at = (ms: number, loop?: boolean) => frameAt({ ...clip, loop }, ms);
  assert.deepEqual(
    [0, 99.999, 100, 199.999, 200, 299.999, 300, 1450].map(ms => at(ms)),
    [4, 4, 5, 5, 6, 6, 4, 6],
  );
  assert.deepEqual(
    [299.999, 300, 1e9].map(ms => at(ms, false)),
    [6, 6, 6],
  );
  // An animation frame timestamp can come before the start time.
  assert.equal(at(-16), 4);
  assert.equal(frameAt({ frames: [7], fps: 0.5 }, 1e12), 7);
  for (const frames of [
    [],
    [-1],
    [1.5],
    [Number.NaN],
    ["1"],
    [Number.MAX_SAFE_INTEGER + 1],
    [undefined],
    new Array(1),
    [0, undefined],
  ]) {
    assert.throws(() => frameAt({ frames: frames as number[], fps: 8 }, 0), RangeError);
  }
  for (const fps of [0, -1, Number.POSITIVE_INFINITY, Number.NaN]) {
    assert.throws(() => frameAt({ frames: [0], fps }, 0), /positive, finite clip fps/);
  }
  for (const ms of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e306]) {
    assert.throws(() => frameAt(clip, ms), /finite animation time/);
  }
  assert.equal(typeof frameAt(clip, Number.MAX_SAFE_INTEGER), "number");
  for (const loop of [1, "true", null]) {
    assert.throws(() => frameAt({ ...clip, loop: loop as unknown as boolean }, 0), /clip loop/);
  }
});

test("clip frame k starts exactly at k × 1000 / fps ms, even where the quotient rounds down", () => {
  const frames = Array.from({ length: 100 }, (_, i) => i);
  // At these starts, Math.floor((ms * fps) / 1000) gives k - 1.
  for (const [fps, k] of [
    [7, 15],
    [30, 31],
    [60, 31],
  ] as const) {
    const start = (k * 1000) / fps;
    assert.equal(Math.floor((start * fps) / 1000), k - 1, `fps ${fps} rounds below frame ${k}`);
    assert.equal(frameAt({ frames, fps }, start), k, `fps ${fps} frame ${k}`);
    assert.equal(frameAt({ frames, fps }, start - 1e-9), k - 1);
  }
  // Every start of the first 1000 frames at common rates.
  for (const fps of [1, 3, 6, 7, 12, 24, 25, 30, 50, 60, 144]) {
    for (let k = 0; k < 1000; k++) {
      const start = (k * 1000) / fps;
      assert.equal(frameAt({ frames, fps, loop: false }, start), Math.min(k, 99));
    }
  }
});

function recorder() {
  const calls: unknown[][] = [];
  let depth = 0;
  const context = {
    canvas: { width: 100, height: 50 },
    save() {
      depth++;
      calls.push(["save"]);
    },
    restore() {
      depth--;
      calls.push(["restore"]);
    },
    translate: (...args: number[]) => calls.push(["translate", ...args]),
    scale: (...args: number[]) => calls.push(["scale", ...args]),
    fillRect: (...args: number[]) => calls.push(["fillRect", ...args]),
    drawImage: (_image: unknown, ...args: number[]) => calls.push(["drawImage", ...args]),
  };
  const art = canvas2d({ width: 100, height: 50, getContext: () => context } as unknown as HTMLCanvasElement);
  return { art, calls, depth: () => depth };
}

test("animate draws the selected sheet frame and rejects frames outside the sheet before it draws", () => {
  const { art, calls } = recorder();
  const sheet = {
    image: {} as CanvasImageSource,
    count: 4,
    frame: (index: number) => ({ x: index * 16, y: 0, width: 16, height: 16 }),
  };
  const box = { x: 3, y: 4, width: 32, height: 32 };
  art.animate(sheet, box, { frames: [0, 3], fps: 4 }, 250);
  assert.deepEqual(calls, [["drawImage", 48, 0, 16, 16, 3, 4, 32, 32]]);
  // Frame 4 fails at once, even while the clip still shows frame 0.
  assert.throws(() => art.animate(sheet, box, { frames: [0, 4], fps: 4 }, 0), /Clip frame 4 .* from 0 to 3/);
  assert.throws(() => art.animate(sheet, box, { frames: [-1], fps: 4 }, 0), /Clip frame -1/);
  assert.throws(() => art.animate(sheet, box, { frames: [0.5], fps: 4 }, 0), RangeError);
  // A sheet count that is not a positive safe integer would skip the bounds check.
  for (const count of [Number.NaN, undefined, 2.5, 0, -1, Number.POSITIVE_INFINITY, "4"]) {
    const bad = { ...sheet, count: count as number };
    assert.throws(() => art.animate(bad, box, { frames: [9], fps: 4 }, 0), /positive integer frame count/);
  }
  assert.throws(
    () => art.animate(sheet, box, { frames: [0], fps: 4, loop: "no" as unknown as boolean }, 0),
    /clip loop/,
  );
  assert.equal(calls.length, 1);
});

test("the camera and layers restore the canvas after each draw, even after a failure", () => {
  const { art, calls, depth } = recorder();
  const draw = (name: string) => () => art.rect(0, 0, 1, 1, name);
  art.camera({ x: 10.4, y: -2.6, zoom: 2 }, () => {
    art.layers([
      { layer: 2, draw: draw("top") },
      { layer: 1, depth: 5, draw: draw("low") },
      { layer: 1, depth: -1, draw: draw("first") },
      { layer: 1, depth: 5, draw: draw("later") },
      { layer: 2, depth: -9, draw: draw("above") },
    ]);
  });
  assert.equal(depth(), 0);
  const fills = calls.filter(call => call[0] === "fillRect").length;
  assert.equal(fills, 5);
  assert.deepEqual(calls.slice(0, 3), [["save"], ["translate", -21, 5], ["scale", 2, 2]]);
  assert.equal(calls.at(-1)?.[0], "restore");

  const names: string[] = [];
  const named = (name: string) => () => names.push(name);
  art.layers([
    { layer: 2, draw: named("top") },
    { layer: 1, depth: 5, draw: named("low") },
    { layer: 1, depth: -1, draw: named("first") },
    { layer: 1, depth: 5, draw: named("later") },
    { layer: 2, depth: -9, draw: named("above") },
  ]);
  assert.deepEqual(names, ["first", "low", "later", "above", "top"]);

  const failure = new Error("draw failed");
  assert.throws(
    () =>
      art.camera({ x: 0, y: 0 }, () =>
        art.layers([
          {
            layer: 0,
            draw() {
              throw failure;
            },
          },
        ]),
      ),
    failure,
  );
  assert.equal(depth(), 0);
  calls.length = 0;
  for (const bad of [{ layer: Number.NaN }, { layer: 0, depth: Number.POSITIVE_INFINITY }]) {
    assert.throws(
      () =>
        art.layers([
          { layer: 0, draw: named("valid") },
          { ...bad, draw() {} },
        ]),
      RangeError,
    );
  }
  for (const view of [
    { x: Number.NaN, y: 0 },
    { x: 0, y: 0, zoom: 0 },
    { x: 0, y: 0, zoom: Infinity },
  ]) {
    assert.throws(() => art.camera(view, () => names.push("camera")), RangeError);
  }
  assert.deepEqual(calls, []);
  assert.equal(names.length, 5);
});

test("follow centers a point and keeps the view inside the world", () => {
  const view = { width: 100, height: 50 };
  const world = { width: 300, height: 200 };
  assert.deepEqual(follow({ x: 150, y: 100 }, view, world), { x: 100, y: 75, zoom: 1 });
  assert.deepEqual(follow({ x: 10, y: 10 }, view, world), { x: 0, y: 0, zoom: 1 });
  assert.deepEqual(follow({ x: 290, y: 199 }, view, world), { x: 200, y: 150, zoom: 1 });
  assert.deepEqual(follow({ x: 150, y: 100 }, { ...view, zoom: 2 }, world), { x: 125, y: 87.5, zoom: 2 });
  // A narrow world stays centered.
  assert.deepEqual(follow({ x: 0, y: 0 }, view, { width: 60, height: 20 }), { x: -20, y: -15, zoom: 1 });
  assert.throws(() => follow({ x: Number.NaN, y: 0 }, view, world), RangeError);
  for (const zoom of [0, -1, Number.POSITIVE_INFINITY]) {
    assert.throws(() => follow({ x: 0, y: 0 }, { ...view, zoom }, world), /positive, finite zoom/);
  }
  for (const size of [0, -10]) {
    for (const [canvas, area] of [
      [{ ...view, width: size }, world],
      [{ ...view, height: size }, world],
      [view, { ...world, width: size }],
      [view, { ...world, height: size }],
    ] as const) {
      assert.throws(() => follow({ x: 0, y: 0 }, canvas, area), /positive canvas and world/);
    }
  }
});

/** A 200 by 100 content box with a 10 px border, at (30, 40) on the page. It shows 4 by 2 tiles of 50 px. */
class Board extends EventTarget {
  offsetWidth = 220;
  offsetHeight = 120;
  clientLeft = 10;
  clientTop = 10;
  clientWidth = 200;
  clientHeight = 100;
  scale = 1;
  root: { activeElement: unknown } = { activeElement: null };
  getRootNode = () => this.root;
  getBoundingClientRect = () => ({
    left: 30,
    top: 40,
    width: this.offsetWidth * this.scale,
    height: this.offsetHeight * this.scale,
  });
  fire(type: string, detail: object) {
    const event = Object.assign(new Event(type, { cancelable: true }), detail);
    this.dispatchEvent(event);
    return event.defaultPrevented;
  }
  point(type: string, clientX: number, clientY: number, detail: object = {}) {
    // Browsers mark the first pointer, but not the clicks that follow it.
    const isPrimary = type !== "click";
    return this.fire(type, { clientX, clientY, button: 0, pointerType: "mouse", isPrimary, ...detail });
  }
  key(key: string, detail: object = {}) {
    return this.fire("keydown", { key, ...detail });
  }
}

function tileBoard(options: { columns?: number; rows?: number; press?: boolean } = {}) {
  const board = new Board();
  const log: unknown[][] = [];
  const at = (tile: Tile | null) => tile && [tile.column, tile.row];
  const tiles = bindTiles(board as unknown as HTMLCanvasElement, {
    columns: 4,
    rows: 2,
    ...options,
    select: tile => log.push(["select", at(tile)]),
    change: (tile, source) => log.push([source, at(tile)]),
  });
  // Return the calls since the last look.
  return { board, tiles, calls: () => log.splice(0) };
}

test("tiles follow the pointer inside the border and ignore points outside the board", () => {
  const { board, tiles, calls } = tileBoard();
  assert.equal(tiles.tile, null);
  board.point("pointermove", 40, 50);
  board.point("pointermove", 89, 99);
  assert.deepEqual(calls(), [["pointer", [0, 0]]]);
  board.point("pointermove", 90, 100, { pointerType: "pen" });
  assert.deepEqual(calls(), [["pointer", [1, 1]]]);
  board.point("pointermove", 45, 55, { pointerType: "touch" });
  // The border, both sides of the board and a secondary button select nothing.
  for (const [x, y] of [
    [39, 60],
    [240, 60],
    [60, 49],
    [60, 150],
  ] as const) {
    board.point("pointermove", x, y);
    board.point("click", x, y);
  }
  board.point("click", 60, 60, { button: 2 });
  board.point("pointerdown", 60, 60);
  assert.deepEqual(calls(), []);
  assert.deepEqual(tiles.tile, { column: 1, row: 1 });
  board.point("click", 239, 149);
  board.point("click", 239, 149);
  assert.deepEqual(calls(), [
    ["pointer", [3, 1]],
    ["select", [3, 1]],
    ["select", [3, 1]],
  ]);
  // A CSS transform scales the box but not the layout sizes.
  board.scale = 0.5;
  board.point("click", 30 + 5 + 26, 40 + 5 + 24);
  assert.deepEqual(calls(), [
    ["pointer", [1, 0]],
    ["select", [1, 0]],
  ]);
  board.scale = 1;
  board.offsetWidth = board.offsetHeight = board.clientWidth = board.clientHeight = 0;
  board.point("pointermove", 60, 60);
  board.point("click", 60, 60);
  assert.deepEqual(calls(), []);
});

test("the tile cursor clears when a mouse leaves, but not for touch or a focused canvas", () => {
  const { board, tiles, calls } = tileBoard();
  board.point("pointermove", 60, 60);
  board.point("pointerleave", 0, 0, { pointerType: "touch" });
  board.root.activeElement = board;
  board.point("pointerleave", 0, 0);
  assert.deepEqual(tiles.tile, { column: 0, row: 0 });
  board.root.activeElement = null;
  board.point("pointerleave", 0, 0);
  board.point("pointerleave", 0, 0);
  assert.equal(tiles.tile, null);
  assert.deepEqual(calls(), [
    ["pointer", [0, 0]],
    ["pointer", null],
  ]);
});

test("arrow keys start at the centre tile and stop at the edges", () => {
  const { board, calls } = tileBoard({ columns: 5, rows: 3 });
  // Nothing is selected before the first move, so Space can still scroll.
  assert.equal(board.key("Enter"), false);
  assert.equal(board.key(" "), false);
  assert.deepEqual(calls(), []);
  assert.equal(board.key("ArrowUp"), true);
  assert.equal(board.key("ArrowUp"), true);
  // A key against an edge reports its tile again.
  assert.deepEqual(calls(), [
    ["key", [2, 0]],
    ["key", [2, 0]],
  ]);
  for (let i = 0; i < 3; i++) board.key("ArrowRight", { repeat: true });
  board.key("ArrowDown");
  board.key("ArrowLeft");
  assert.deepEqual(calls(), [
    ["key", [3, 0]],
    ["key", [4, 0]],
    ["key", [4, 0]],
    ["key", [4, 1]],
    ["key", [3, 1]],
  ]);
  assert.equal(board.key("Enter"), true);
  assert.equal(board.key(" "), true);
  assert.equal(board.key(" ", { repeat: true }), true);
  assert.deepEqual(calls(), [
    ["select", [3, 1]],
    ["select", [3, 1]],
  ]);
  for (const modifier of ["ctrlKey", "altKey", "metaKey"])
    for (const key of ["ArrowLeft", "Enter"]) assert.equal(board.key(key, { [modifier]: true }), false);
  assert.equal(board.key("Tab"), false);
  assert.equal(board.key("a"), false);
  assert.deepEqual(calls(), []);
});

test("tiles can select on press, and unbind removes every listener", () => {
  const { board, tiles, calls } = tileBoard({ press: true });
  board.point("pointerdown", 60, 60, { pointerType: "touch" });
  board.point("click", 60, 60);
  board.point("pointerdown", 160, 60, { button: 2 });
  // A second finger during a pinch is not a selection.
  board.point("pointerdown", 160, 60, { pointerType: "touch", isPrimary: false });
  assert.deepEqual(calls(), [
    ["pointer", [0, 0]],
    ["select", [0, 0]],
  ]);
  tiles.unbind();
  for (const type of ["pointermove", "pointerdown", "click", "pointerleave"]) board.point(type, 160, 60);
  assert.equal(board.key("ArrowRight"), false);
  board.key("Enter");
  assert.deepEqual(calls(), []);
});

test("tile boards reject invalid sizes before they bind", () => {
  for (const size of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, "4"])
    for (const name of ["columns", "rows"])
      assert.throws(() => tileBoard({ [name]: size }), {
        name: "RangeError",
        message: /tile columns and rows/,
      });
});

/** Install a page with one canvas size and one pixel ratio, and record the observers that remain. */
function sizedPage(t: TestContext, options?: { maxRatio?: number }, onResize = () => {}) {
  const canvas = { clientWidth: 300, clientHeight: 150 };
  const observers = new Set<() => void>();
  const queries: { text: string; target: EventTarget }[] = [];
  const page = {
    devicePixelRatio: 1,
    matchMedia(text: string) {
      const target = new EventTarget();
      queries.push({ text, target });
      return target;
    },
    ResizeObserver: class {
      callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe(target: unknown) {
        assert.equal(target, canvas);
        observers.add(this.callback);
      }
      disconnect() {
        observers.delete(this.callback);
      }
    },
  };
  for (const [name, value] of Object.entries(page)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const sizes: number[][] = [];
  return {
    canvas,
    observers,
    queries,
    observe: () =>
      observeCanvas(
        canvas as HTMLCanvasElement,
        ({ width, height, ratio }) => {
          sizes.push([width, height, ratio]);
          onResize();
        },
        options,
      ),
    layout(width: number, height: number) {
      Object.assign(canvas, { clientWidth: width, clientHeight: height });
      for (const callback of observers) callback();
    },
    /** Change the ratio. Only a query for the previous ratio hears about it. */
    ratio(value: number) {
      const previous = `(resolution: ${globalThis.devicePixelRatio}dppx)`;
      Object.assign(globalThis, { devicePixelRatio: value });
      for (const { text, target } of [...queries])
        if (text === previous) target.dispatchEvent(new Event("change"));
    },
    // Return the calls since the last look.
    calls: () => sizes.splice(0),
  };
}

test("a canvas reports its size once, then only when a value changes", t => {
  const page = sizedPage(t);
  page.observe();
  assert.deepEqual(page.calls(), [[300, 150, 1]]);
  // Browsers report a new observer at once, and again for changes below one pixel.
  page.layout(300, 150);
  page.layout(300, 150);
  assert.deepEqual(page.calls(), []);
  page.layout(400, 150);
  page.layout(400, 200);
  assert.deepEqual(page.calls(), [
    [400, 150, 1],
    [400, 200, 1],
  ]);
  assert.deepEqual(page.canvas, { clientWidth: 400, clientHeight: 200 });
});

test("a canvas reports each pixel ratio up to the limit", t => {
  const page = sizedPage(t);
  page.observe();
  page.calls();
  for (const ratio of [1.25, 2, 3, 4, 1.5, 0.5]) page.ratio(ratio);
  assert.deepEqual(page.calls(), [
    [300, 150, 1.25],
    [300, 150, 2],
    [300, 150, 1.5],
    [300, 150, 0.5],
  ]);
  // A zoom can change both values. The later layout report repeats the same size.
  Object.assign(page.canvas, { clientWidth: 150, clientHeight: 75 });
  page.ratio(1);
  page.layout(150, 75);
  assert.deepEqual(page.calls(), [[150, 75, 1]]);
});

test("a canvas uses its own ratio limit", t => {
  const page = sizedPage(t, { maxRatio: 1.5 });
  page.ratio(2);
  page.observe();
  page.ratio(3);
  page.ratio(1);
  assert.deepEqual(page.calls(), [
    [300, 150, 1.5],
    [300, 150, 1],
  ]);
});

test("a canvas without a size reports nothing until it has one", t => {
  const page = sizedPage(t);
  Object.assign(page.canvas, { clientWidth: 0, clientHeight: 0 });
  page.observe();
  page.layout(300, 0);
  page.layout(0, 150);
  page.ratio(2);
  assert.deepEqual(page.calls(), []);
  page.layout(300, 150);
  assert.deepEqual(page.calls(), [[300, 150, 2]]);
  // A canvas that returns at the same size keeps its bitmap.
  page.layout(0, 0);
  page.layout(300, 150);
  assert.deepEqual(page.calls(), []);
});

test("a stopped canvas observer reports nothing, and a second stop is safe", t => {
  const page = sizedPage(t);
  const stop = page.observe();
  page.ratio(2);
  page.calls();
  stop();
  stop();
  assert.equal(page.observers.size, 0);
  const queries = page.queries.length;
  page.ratio(1);
  page.layout(500, 500);
  assert.deepEqual(page.calls(), []);
  assert.equal(page.queries.length, queries);
});

test("a canvas observer leaves nothing behind when it cannot start", t => {
  const failing = sizedPage(t, {}, () => {
    throw new Error("No context");
  });
  assert.throws(failing.observe, /No context/);
  assert.equal(failing.observers.size, 0);
  assert.equal(failing.queries.length, 0);
  for (const maxRatio of [0, 0.99, -1, Number.NaN, Number.POSITIVE_INFINITY, "2" as unknown as number]) {
    const page = sizedPage(t, { maxRatio });
    assert.throws(page.observe, { name: "RangeError", message: /maxRatio/ });
    assert.deepEqual(page.calls(), []);
    assert.equal(page.observers.size + page.queries.length, 0);
  }
});

test("a custom host can serve the complete UI at one URL", async () => {
  const source = readFileSync("dist/src/client/ui.js", "base64");
  const standalone = await import("data:text/javascript;base64," + source);
  const entry = await import("../src/client/ui.ts");
  assert.deepEqual(Object.keys(standalone), Object.keys(entry));
});
