import { connect } from "../../src/client/lobby.ts";
import { isSite, stepLimit, type Site, width, depth } from "../terrain/landscape.ts";
import { Cache, nearest, count, origin, owner, side, tileBytes } from "./regions.ts";
import type { Move } from "./serve.ts";

const options = new URLSearchParams(location.hash.slice(1));
const eager = options.has("eager");
const bytes = tileBytes + 32;
const budget = Number(options.get("kib") ?? 1200);
const limit = eager ? count : Math.min(count, Math.floor((budget * 1024) / bytes));
if (!Number.isFinite(budget) || limit < 2) {
  document.body.textContent =
    "Choose a tile budget of at least 150 KiB in the address fragment, then reload. Example #kib=150";
  throw new Error("Use #kib=150 or more.");
}
const cache = new Cache();
function element<T extends HTMLElement = HTMLElement>(selector: string) {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(selector);
  return el;
}
const canvas = element<HTMLCanvasElement>("canvas");
const ctx = canvas.getContext("2d");
if (!ctx) throw new Error("Enable Canvas to play.");
const retry = element<HTMLButtonElement>("#retry");
retry.onclick = () => cache.retry();
let player: Site | undefined,
  players: Site[] = [],
  slot = 0;
let start = 0,
  last = 0,
  cold = 0,
  stalls = 0,
  worst = 0;
let pending = 0,
  epoch = -1;
let status = "Ready";
let waiting: number | undefined;
const ready = () => player && cache.ready.has(owner(player)) && (!eager || cache.ready.size === count);
const room = connect<Site[], Move>(
  frame => {
    if ("epoch" in frame && typeof frame.epoch === "number" && epoch !== frame.epoch) {
      epoch = frame.epoch;
      pending = 0;
    }
    if ((frame.ack ?? 0) >= pending) pending = 0;
    if (!frame.connected.every(Boolean)) {
      player = undefined;
      cache.focus([]);
      return;
    }
    const next = frame.state[frame.slot];
    if (!next) return;
    slot = frame.slot;
    players = frame.state;
    if (!player || player.x !== next.x || player.z !== next.z) {
      if (!player) last = performance.now();
      if (!start) start = last;
      player = next;
      cache.focus(nearest(next, limit));
      status = "Ready";
    }
  },
  () => {
    pending = start = cold = stalls = worst = cache.peak = 0;
    epoch = -1;
    waiting = undefined;
    players = [];
    previous = "";
    player = undefined;
    cache.focus([]);
  },
);
function sample(p: Site) {
  const id = owner(p),
    tile = cache.ready.get(id);
  if (!tile) return;
  const { x, z } = origin(id);
  const offset = 9 * ((p.z - z) * side + p.x - x);
  return {
    height: tile.ground.getFloat64(offset, true),
    cover: tile.ground.getUint8(offset + 8),
    receipt: tile.receipt,
  };
}
const arrows: Record<string, Site> = {
  ArrowUp: { x: 0, z: -1 },
  ArrowLeft: { x: -1, z: 0 },
  ArrowDown: { x: 0, z: 1 },
  ArrowRight: { x: 1, z: 0 },
};
function step(delta: Site) {
  if (pending || !player || !ready()) return;
  const next = { x: player.x + delta.x, z: player.z + delta.z };
  if (!isSite(next)) {
    status = "Map edge";
    return;
  }
  cache.focus(nearest(player, limit, next));
  const a = sample(player),
    b = sample(next);
  if (!a || !b) {
    waiting = owner(next);
    status = "Wait for terrain, then retry";
    return;
  }
  if (b.cover || Math.abs(a.height - b.height) > stepLimit) {
    status = "Trail blocked";
    return;
  }
  pending = room.send({ ...next, receipt: b.receipt }) || 0;
}
document.querySelectorAll("nav button").forEach((button, i) => {
  const delta = Object.values(arrows)[i];
  if (delta) button.addEventListener("click", () => step(delta));
});
addEventListener("keydown", e => {
  // The browser uses these for its own shortcuts, such as Alt+Left to go back.
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const delta = arrows[e.key];
  if (delta && e.composedPath()[0] === e.target) {
    e.preventDefault();
    step(delta);
  }
});
addEventListener("pagehide", () => cache.focus([]));

let previous = "";
function draw() {
  requestAnimationFrame(draw);
  if (!ctx || !player) return;
  const now = performance.now(),
    gap = now - last;
  last = now;
  if (gap > 50) stalls++;
  worst = Math.max(worst, gap);
  if (waiting !== undefined && cache.ready.has(waiting)) {
    if (status === "Wait for terrain, then retry") status = "Ready";
    waiting = undefined;
  }
  const signature = JSON.stringify([players, slot, [...cache.ready.keys()], cache.failed.size, status]);
  if (signature === previous) return;
  previous = signature;
  ctx.fillStyle = "#24493f";
  ctx.fillRect(0, 0, 384, 288);
  const left = 192 - player.x * 8,
    top = 144 - player.z * 8;
  for (const [id, tile] of cache.ready) {
    const { x, z } = origin(id),
      dx = left + x * 8,
      dy = top + z * 8;
    const w = x + 16 === width ? 136 : 128,
      h = z + 16 === depth ? 136 : 128;
    ctx.putImageData(tile.image, dx, dy, 0, 0, w, h);
    ctx.strokeStyle = "#ffffff88";
    ctx.lineWidth = 1;
    ctx.strokeRect(dx + 0.5, dy + 0.5, w - 1, h - 1);
  }
  for (const i of [1 - slot, slot]) {
    const p = players[i];
    if (!p || !cache.ready.has(owner(p))) continue;
    ctx.beginPath();
    ctx.arc(left + p.x * 8 + 4, top + p.z * 8 + 4, 6, 0, 2 * Math.PI);
    ctx.fillStyle = i === slot ? "#f76221" : "#5041ab";
    ctx.fill();
    ctx.strokeStyle = "white";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  if (!cold && ready()) cold = performance.now() - start;
  element("#seat").textContent = "Player " + (slot + 1) + " · Orange";
  element("#stats").textContent =
    (eager ? "Eager" : "Stream") +
    " · " +
    cache.ready.size +
    " / " +
    limit +
    " tiles · " +
    Math.ceil((cache.ready.size * bytes) / 1024) +
    " KiB";
  retry.hidden = !cache.failed.size;
  element("#status").textContent = cache.failed.size
    ? "Tile unavailable"
    : ready()
      ? status
      : "Load in progress";
  element("footer").textContent =
    "X " + player.x + " · Z " + player.z + " · Height " + (sample(player)?.height.toFixed(2) ?? "…") + " m";
}
requestAnimationFrame(draw);
Object.defineProperty(window, "trailMetrics", {
  get: () => ({
    cold,
    stalls,
    worst,
    peak: cache.peak,
    resident: [...cache.ready.keys()],
    players,
    slot,
    limit,
  }),
});
