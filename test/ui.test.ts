import assert from "node:assert/strict";
import test from "node:test";
import { bindControls, canvas2d, scoreboard } from "../src/client/ui.ts";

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
  assert.throws(() => bindControls([{ button: {} as HTMLButtonElement }]), /run or hold/);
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
