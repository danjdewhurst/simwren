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
const points = Array.from({ length: width * height }, (_, i) => {
  const cell = { x: i % width, y: height - 1 - Math.floor(i / width) };
  const button = document.createElement("button");
  button.onclick = () => {
    selected = true;
    anchor = cell;
    render();
  };
  board.append(button);
  return { button, cell };
});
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
  confirm.disabled = pending > 0 || !selected || !!result.error;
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
    confirm.disabled = true;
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
