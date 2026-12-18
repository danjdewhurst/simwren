import {
  generate,
  paint,
  parseLandscape,
  sample,
  size,
  width,
  depth,
  type Landscape,
  type Site,
  type Brush,
} from "./landscape.ts";
import { route, walker } from "./game.ts";

function get<T extends HTMLElement = HTMLButtonElement>(id: string) {
  return document.getElementById(id) as T;
}
const canvas = document.querySelector("canvas");
const ctx = canvas?.getContext("2d");
if (!canvas || !ctx) throw new Error("Enable Canvas to open Terrain.");
const seed = get<HTMLInputElement>("seed"),
  radius = get<HTMLInputElement>("radius"),
  grid = get<HTMLInputElement>("grid"),
  file = get<HTMLInputElement>("file"),
  notice = get("notice");
let map = parseLandscape(await (await fetch("/map.json")).json());
let tool: Brush = "Raise",
  cursor: Site = { x: 64, z: 48 },
  last: Site | undefined,
  player: Site | undefined,
  path: Site[] = [];
let pointer: number | undefined;
let revision = 0;
const history: Landscape[] = [];
const unit = 8;
function draw() {
  if (!ctx) return;
  for (const [z, row] of map.heights.entries())
    for (const [x, h] of row.entries()) {
      const west = row[x - 1] ?? h,
        north = map.heights[z - 1]?.[x] ?? h;
      const light = 40 + h * 1.55 + (h - west + h - north) * 22;
      const cover = map.cover[z]?.[x];
      ctx.fillStyle =
        cover === "river"
          ? `hsl(193 65% ${Math.max(27, Math.min(55, 40 + h))}%)`
          : `hsl(${158 - h * 5.5} 33% ${Math.max(22, Math.min(80, light))}%)`;
      ctx.fillRect(x * unit, z * unit, unit, unit);
      if (cover === "pine") {
        ctx.fillStyle = "#123f34";
        ctx.beginPath();
        ctx.moveTo(x * 8 + 4, z * 8);
        ctx.lineTo(x * 8, z * 8 + 8);
        ctx.lineTo(x * 8 + 8, z * 8 + 8);
        ctx.fill();
      } else if (cover !== "river") {
        ctx.fillStyle = "#18381d48";
        if (Math.floor(h / 2) !== Math.floor(west / 2)) ctx.fillRect(x * 8, z * 8, 1, 8);
        if (Math.floor(h / 2) !== Math.floor(north / 2)) ctx.fillRect(x * 8, z * 8, 8, 1);
      }
    }
  if (grid.checked) {
    ctx.strokeStyle = "#ffffff80";
    for (let x = 0; x < width; x += size)
      for (let z = 0; z < depth; z += size) ctx.strokeRect(x * 8 + 4, z * 8 + 4, size * 8, size * 8);
  }
  ctx.fillStyle = "#fff";
  for (const p of path) ctx.fillRect(8 * p.x + 2, 8 * p.z + 2, 4, 4);
  const p = player ?? cursor;
  ctx.beginPath();
  ctx.arc(p.x * 8 + 4, p.z * 8 + 4, player ? 8 : radius.valueAsNumber * 8 + 4, 0, 2 * Math.PI);
  ctx.fillStyle = player ? "#f76221" : "#ffffff22";
  ctx.fill();
  ctx.strokeStyle = "white";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.lineWidth = 1;
  get("readout").textContent =
    `X ${p.x} · Z ${p.z} · Height ${sample(map, p).toFixed(2)} m · ${map.cover[p.z]?.[p.x]}`;
  get("undo").disabled = !history.length || !!player;
}
function remember() {
  history.push(map);
  if (history.length > 30) history.shift();
}
function reset(next: Landscape) {
  revision++;
  pointer = undefined;
  map = next;
  seed.value = String(map.seed);
  last = player = undefined;
  path = [];
  get("walk").textContent = "▶ Playtest";
  draw();
}
function guard(fn: () => void) {
  try {
    fn();
  } catch (error) {
    notice.textContent = error instanceof Error ? error.message : "Invalid map.";
  }
}
for (const name of ["Raise", "Lower", "River", "Forest", "Clear"] as const) {
  const button = document.createElement("button");
  button.textContent = name;
  button.ariaPressed = String(name === tool);
  button.onclick = () => {
    tool = name;
    for (const b of get("brushes").children) b.ariaPressed = String(b === button);
    reset(map);
    notice.textContent =
      name === "Clear" ? "Remove trees and water. Keep bed height." : "Drag to paint the landscape.";
  };
  get("brushes").append(button);
}
radius.oninput = () => {
  get("meters").textContent = radius.value;
  draw();
};
grid.onchange = draw;
get("generate").onclick = () =>
  guard(() => {
    const next = generate(seed.valueAsNumber);
    remember();
    reset(next);
    notice.textContent = "New landscape ready.";
  });
get("undo").onclick = () => {
  const previous = history.pop();
  if (previous) reset(previous);
};
get("open").onclick = () => file.click();
file.onchange = async () => {
  const selected = file.files?.[0];
  file.value = "";
  if (!selected) return;
  const request = ++revision;
  try {
    if (selected.size > 4194304) throw new RangeError("Choose a map under 4 MiB.");
    const text = await selected.text();
    if (request !== revision) return;
    const next = parseLandscape(JSON.parse(text));
    remember();
    reset(next);
    notice.textContent = "Map loaded.";
  } catch {
    if (request !== revision) return;
    notice.textContent = "Cannot open map. Choose a version 1 landscape under 4 MiB.";
  }
};
get("save").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(map)], { type: "application/json" }));
  a.download = "landscape.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
get("walk").onclick = () =>
  guard(() => {
    if (player) {
      reset(map);
      notice.textContent = "Drag to sculpt.";
      return;
    }
    revision++;
    pointer = last = undefined;
    player = walker(map).initial();
    get("walk").textContent = "Stop";
    notice.textContent = "Tap grass to walk. Trees, water and steps over 1 m block travel.";
    draw();
  });
setInterval(() => {
  const next = path.shift();
  if (player && next) {
    player = walker(map).step({ ...player, y: sample(map, player) }, [next]);
    draw();
  }
}, 60);
function point(event: PointerEvent): Site {
  const box = (event.currentTarget as HTMLCanvasElement).getBoundingClientRect();
  const index = (n: number, max: number) => Math.max(0, Math.min(max, Math.floor(n * (max + 1))));
  return {
    x: index((event.clientX - box.left) / box.width, width),
    z: index((event.clientY - box.top) / box.height, depth),
  };
}
canvas.onpointerdown = e => {
  if (!e.isPrimary || e.button !== 0 || pointer !== undefined) return;
  revision++;
  cursor = point(e);
  if (player) {
    path = route(map, player, cursor);
    notice.textContent = path.length ? "Route found." : "No move. Choose reachable grass.";
  } else {
    canvas.setPointerCapture(e.pointerId);
    pointer = e.pointerId;
    remember();
    last = cursor;
    map = paint(map, tool, cursor, radius.valueAsNumber);
  }
  draw();
};
canvas.onpointermove = e => {
  if (pointer === e.pointerId && !(e.buttons & 1)) pointer = last = undefined;
  if (!e.isPrimary || (pointer !== undefined && pointer !== e.pointerId)) return;
  cursor = point(e);
  if (last && !player) {
    revision++;
    const dx = cursor.x - last.x,
      dz = cursor.z - last.z,
      n = Math.max(Math.abs(dx), Math.abs(dz));
    for (let i = 1; i <= n; i++)
      map = paint(
        map,
        tool,
        { x: last.x + Math.round((dx * i) / n), z: last.z + Math.round((dz * i) / n) },
        radius.valueAsNumber,
      );
    last = cursor;
  }
  draw();
};
canvas.onlostpointercapture = e => {
  if (pointer === e.pointerId) pointer = last = undefined;
};
reset(map);
