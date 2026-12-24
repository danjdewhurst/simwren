import { connect } from "../../src/client/connection.ts";
import { type Cell, type Edit, footprint } from "../../src/construction.ts";
import type { Snapshot } from "../../src/game.ts";
import { height, limit, site, width, type Yard, type Request } from "./game.ts";

const board = document.querySelector("#board");
const tools = document.querySelector("nav");
const player = document.querySelector("#player");
const output = document.querySelector("output");
const confirm = document.querySelector<HTMLButtonElement>("#confirm");
if (!board || !tools || !player || !output || !confirm) throw new Error("Check Beam Yard HTML controls");

let pending = 0;
let snapshot: Snapshot<Yard> | undefined;
let kind: Edit["kind"] = "floor";
let vertical = false;
let selected = true;
let anchor = { x: 3, y: 0 };
const symbols = { wall: "▦", floor: "≡", roof: "▲", support: "工", remove: "×" };
const reasons = {
  invalid: "Invalid edit",
  bounds: "Outside grid",
  owner: "Other player's part",
  empty: "No part here",
  support: "Needs support",
  limit: "Part limit",
  overlap: "Overlap",
};
const buttons = new Map<string, HTMLButtonElement>();
for (const tool of ["support", "wall", "floor", "roof", "remove"] as const) {
  const button = document.createElement("button");
  button.textContent = `${symbols[tool]} ${tool}`;
  button.onclick = () => {
    selected = true;
    kind = tool;
    vertical = kind === "wall";
    render();
  };
  tools.append(button);
  buttons.set(tool, button);
}
const rotate = document.createElement("button");
rotate.onclick = () => {
  selected = true;
  vertical = !vertical;
  render();
};
tools.append(rotate);
function child(parent: Element, role: string) {
  const element = document.createElement("div");
  element.setAttribute("role", role);
  parent.append(element);
  return element;
}
const rows = Array.from({ length: height }, (_, i) => ({ row: child(board, "row"), y: height - 1 - i }));
const points = rows.flatMap(({ row, y }) =>
  Array.from({ length: width }, (_, x) => {
    const cell = { x, y };
    const button = document.createElement("button");
    button.tabIndex = -1;
    button.onclick = () => {
      selected = true;
      anchor = cell;
      render();
    };
    // The grid is one Tab stop: the cell that had the focus last.
    button.onfocus = () => {
      for (const other of points) other.button.tabIndex = other.button === button ? 0 : -1;
    };
    button.onkeydown = event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const next = neighbour(cell, event.key);
      if (!next) return;
      event.preventDefault();
      point(next)?.focus();
    };
    child(row, "gridcell").append(button);
    return { button, cell };
  }),
);
function point({ x, y }: Cell) {
  return points.find(({ cell }) => cell.x === x && cell.y === y)?.button;
}
function neighbour({ x, y }: Cell, key: string): Cell | undefined {
  if (key === "ArrowLeft") return { x: x - 1, y };
  if (key === "ArrowRight") return { x: x + 1, y };
  if (key === "ArrowUp") return { x, y: y + 1 };
  if (key === "ArrowDown") return { x, y: y - 1 };
  if (key === "Home") return { x: 0, y };
  if (key === "End") return { x: width - 1, y };
}
point(anchor)?.setAttribute("tabindex", "0");
/** A disabled button loses the focus. Return a keyboard player to the last selected cell. */
function block(blocked: boolean) {
  if (!confirm) return;
  if (blocked && confirm.matches(":focus-visible")) point(anchor)?.focus();
  confirm.disabled = blocked;
}
function command(cell: Cell): Edit {
  return kind === "remove" ? { ...cell, kind } : { ...cell, kind, vertical };
}
function label(cell: Cell) {
  return String.fromCharCode(65 + cell.x) + (cell.y + 1);
}
function render() {
  if (!snapshot || !player || !output || !confirm) return;
  const { slot, state, connected } = snapshot;
  const count = state.parts.filter(p => p.owner === slot).length;
  player.textContent = `P${slot + 1} · ${count}/${limit} parts · ${connected.every(Boolean) ? "Duo" : "Solo"}`;
  rotate.disabled = kind === "support" || kind === "remove";
  rotate.textContent = rotate.disabled ? "Rotate" : vertical ? "↻ Vertical" : "↻ Horizontal";
  for (const [key, button] of buttons) button.setAttribute("aria-pressed", String(key === kind));
  const edit = command(anchor);
  const result = site.preview(state, slot, edit);
  const ghost = edit.kind === "remove" ? [anchor] : footprint(edit);
  const occupied = new Map(state.parts.flatMap(p => footprint(p).map(c => [label(c), p] as const)));
  for (const { cell, button } of points) {
    const name = label(cell);
    const part = occupied.get(name);
    const active = selected && ghost.some(c => label(c) === name);
    const valid = !!site.preview(state, slot, command(cell)).next;
    button.className = part ? (part.owner === slot ? "built" : "built other") : valid ? "valid" : "";
    if (active) button.className += result.error ? " ghost bad" : " ghost";
    button.textContent = part ? symbols[part.kind] : active ? symbols[kind] : valid ? "●" : "·";
    button.setAttribute(
      "aria-label",
      `${name} ${part ? `P${part.owner + 1} ${part.kind}` : "empty"}${valid ? " available" : ""}`,
    );
  }
  const message = result.error
    ? reasons[result.error]
    : edit.kind === "remove"
      ? `Remove · Estimated collapse count: ${result.collapsed}`
      : "Ready to build";
  const text = !selected ? "Select a snap point" : `${label(anchor)} · ${message}`;
  if (output.textContent !== text) output.textContent = text;
  output.className = selected && result.error ? "bad" : "";
  block(pending > 0 || !selected || !!result.error);
}
const room = connect<Yard, Request>(
  frame => {
    if (snapshot && snapshot.state.match !== frame.state.match) {
      selected = false;
      pending = 0;
    }
    if ((frame.ack ?? 0) >= pending) pending = 0;
    snapshot = frame;
    render();
  },
  reason => {
    snapshot = undefined;
    player.textContent = reason === "full" ? "Room full" : "Disconnected";
    block(true);
  },
);
confirm.onclick = () => {
  if (!snapshot || pending || !selected) return;
  const sequence = room.send({ match: snapshot.state.match, edit: command(anchor) });
  if (sequence) {
    pending = sequence;
    selected = false;
  }
  render();
};
