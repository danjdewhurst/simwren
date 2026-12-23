import {
  type Beetle,
  columns,
  entries,
  isRock,
  kinds,
  nest,
  position,
  range,
  routes,
  rows,
  type State,
} from "./game.ts";

export const tile = 60;
const owners = ["#ff9d5c", "#6cc7f2"];
type Context = CanvasRenderingContext2D;
const column = (cell: number) => cell % columns;
const row = (cell: number) => Math.floor(cell / columns);
const middle = (index: number) => (index + 0.5) * tile;

function disc(ctx: Context, x: number, y: number, radius: number, fill: string) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function ground(ctx: Context) {
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++) {
      ctx.fillStyle = (x + y) % 2 ? "#5b8a4c" : "#64954f";
      ctx.fillRect(x * tile, y * tile, tile, tile);
      if (!isRock(y * columns + x)) continue;
      disc(ctx, middle(x), middle(y) + 5, 24, "#4a4f4b");
      disc(ctx, middle(x) - 3, middle(y), 21, "#8b918a");
      disc(ctx, middle(x) - 8, middle(y) - 6, 9, "#a9afa6");
    }
}

/** Mark the walk from each gate, so players can see what a new thorn changes. */
function trails(ctx: Context, cells: readonly number[]) {
  const walk = routes(cells);
  const trail = new Set<number>();
  for (const entry of entries)
    for (let cell = entry; cell >= 0 && cell !== nest; cell = walk(cell).next) trail.add(cell);
  for (const cell of trail) {
    const to = walk(cell).next;
    if (to < 0) continue;
    for (const share of [0, 0.5])
      disc(
        ctx,
        middle(column(cell) + (column(to) - column(cell)) * share),
        middle(row(cell) + (row(to) - row(cell)) * share),
        4,
        "#e6d9a2",
      );
  }
}

function thorn(ctx: Context, cell: number, owner: number, loaded: boolean) {
  const x = middle(column(cell)),
    y = middle(row(cell));
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = "#1f4b2c";
  ctx.beginPath();
  for (let point = 0; point < 16; point++) {
    const radius = point % 2 ? 16 : 27;
    const angle = (point * Math.PI) / 8;
    ctx.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
  }
  ctx.fill();
  ctx.restore();
  disc(ctx, x, y, 14, "#2f7040");
  // Shape as well as color tells the players apart: a disc for the first and a square for the second.
  ctx.fillStyle = owners[owner] ?? "#fff";
  if (owner === 0) disc(ctx, x, y, loaded ? 9 : 6, ctx.fillStyle);
  else {
    const half = loaded ? 8 : 5;
    ctx.fillRect(x - half, y - half, half * 2, half * 2);
  }
}

function beetle(ctx: Context, item: Beetle) {
  const at = position(item);
  const x = middle(at.x),
    y = middle(at.y);
  const shell = item.kind === "shell";
  const angle = Math.atan2(row(item.to) - row(item.cell), column(item.to) - column(item.cell));
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.strokeStyle = "#1c1420";
  ctx.lineWidth = 3;
  for (const leg of [-8, 0, 8]) {
    ctx.beginPath();
    ctx.moveTo(leg, -18);
    ctx.lineTo(leg, 18);
    ctx.stroke();
  }
  disc(ctx, 13, 0, 7, "#1c1420");
  ctx.fillStyle = shell ? "#5a3f86" : "#b23a32";
  ctx.beginPath();
  ctx.ellipse(0, 0, shell ? 19 : 14, shell ? 16 : 11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-14, 0);
  ctx.lineTo(13, 0);
  ctx.stroke();
  ctx.restore();
  if (item.hp === item.maxHp) return;
  ctx.fillStyle = "#1c1420";
  ctx.fillRect(x - 18, y - 28, 36, 6);
  ctx.fillStyle = "#ffe08a";
  ctx.fillRect(x - 17, y - 27, (34 * item.hp) / item.maxHp, 4);
}

export interface Marker {
  cell: number;
  allowed: boolean;
}

export function draw(ctx: Context, state: State, marker: Marker | null) {
  ctx.clearRect(0, 0, columns * tile, rows * tile);
  ground(ctx);
  trails(
    ctx,
    state.thorns.map(item => item.cell),
  );
  for (const entry of entries) {
    ctx.fillStyle = "#3a2b1d";
    ctx.fillRect(0, row(entry) * tile + 6, 12, tile - 12);
  }
  const nestX = middle(column(nest)),
    nestY = middle(row(nest));
  disc(ctx, nestX, nestY, 27, "#6d4a2a");
  disc(ctx, nestX, nestY, 19, "#3f2a18");
  for (const [dx, dy] of [
    [-7, 3],
    [7, 3],
    [0, -6],
  ] as const)
    disc(ctx, nestX + dx, nestY + dy, 7, "#f4efdc");
  for (const item of state.thorns) thorn(ctx, item.cell, item.owner, item.wait === 0);
  for (const item of state.beetles) beetle(ctx, item);
  ctx.strokeStyle = "#fff3b8";
  ctx.lineWidth = 3;
  for (const shot of state.shots) {
    ctx.beginPath();
    ctx.moveTo(middle(column(shot.from)), middle(row(shot.from)));
    ctx.lineTo(middle(shot.x), middle(shot.y));
    ctx.stroke();
  }
  if (!marker) return;
  const x = column(marker.cell),
    y = row(marker.cell);
  ctx.strokeStyle = marker.allowed ? "#ffffff" : "#ffb3a3";
  ctx.lineWidth = 4;
  if (!marker.allowed) ctx.setLineDash([8, 6]);
  ctx.strokeRect(x * tile + 3, y * tile + 3, tile - 6, tile - 6);
  if (marker.allowed) {
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(middle(x), middle(y), range * tile, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

/** Move each beetle between two snapshots. New beetles and beetles that change tile keep a steady pace. */
export function blend(from: State, to: State, share: number): State {
  if (from.serial > to.serial) return to;
  const before = new Map(from.beetles.map(item => [item.id, item]));
  return {
    ...to,
    beetles: to.beetles.map(item => {
      const old = before.get(item.id);
      if (!old) return item;
      if (old.cell === item.cell) return { ...item, walked: old.walked + (item.walked - old.walked) * share };
      // The beetle reached a new tile on this tick. Finish the last part of the old walk first.
      const pace = kinds[item.kind].pace;
      return { ...item, cell: old.cell, to: old.to, walked: old.walked + (pace - old.walked) * share };
    }),
  };
}
