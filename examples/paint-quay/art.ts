import { bare, columns, type Move, moves, type Point, rows, slots, type View } from "./game.ts";

type Context = CanvasRenderingContext2D;
type Mark = (ctx: Context, x: number, y: number) => void;

const ink = "#1b2438";
const turn = Math.PI * 2;

function line(ctx: Context, points: readonly (readonly [number, number])[]) {
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.stroke();
}
function disc(ctx: Context, x: number, y: number, radius: number) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, turn);
}
/** Draw each point as a spot. */
function spots(ctx: Context, x: number, y: number, radius: number, points: readonly [number, number][]) {
  for (const [dx, dy] of points) {
    disc(ctx, x + dx, y + dy, radius);
    ctx.fill();
  }
}

/** Colours alone do not separate eight painters, so each also has a pattern. A pattern repeats on every tile. */
export const paints: readonly { name: string; color: string; dark: string; text: string; mark: Mark }[] = [
  {
    name: "Red",
    color: "#e5484d",
    dark: "#a3262f",
    text: "#fff",
    mark: (ctx, x, y) =>
      spots(ctx, x, y, 0.11, [
        [0.25, 0.25],
        [0.75, 0.75],
      ]),
  },
  {
    name: "Blue",
    color: "#3b7de0",
    dark: "#2152a5",
    text: "#fff",
    mark: (ctx, x, y) => {
      line(ctx, [
        [x, y + 0.5],
        [x + 0.5, y],
      ]);
      line(ctx, [
        [x + 0.5, y + 1],
        [x + 1, y + 0.5],
      ]);
    },
  },
  {
    name: "Yellow",
    color: "#f7cf3c",
    dark: "#b98a10",
    text: ink,
    mark: (ctx, x, y) => {
      for (const dy of [0.25, 0.75])
        line(ctx, [
          [x, y + dy],
          [x + 1, y + dy],
        ]);
    },
  },
  {
    name: "Green",
    color: "#35a466",
    dark: "#1c6b40",
    text: "#fff",
    mark: (ctx, x, y) => {
      ctx.fillRect(x, y, 0.5, 0.5);
      ctx.fillRect(x + 0.5, y + 0.5, 0.5, 0.5);
    },
  },
  {
    name: "Purple",
    color: "#8c5bd6",
    dark: "#5b3599",
    text: "#fff",
    mark: (ctx, x, y) => {
      disc(ctx, x + 0.5, y + 0.5, 0.25);
      ctx.stroke();
    },
  },
  {
    name: "Pink",
    color: "#f59ac3",
    dark: "#b9578a",
    text: ink,
    mark: (ctx, x, y) => {
      for (const dx of [0.25, 0.75])
        line(ctx, [
          [x + dx, y],
          [x + dx, y + 1],
        ]);
    },
  },
  {
    name: "Aqua",
    color: "#4cd3d6",
    dark: "#1d8b93",
    text: ink,
    mark: (ctx, x, y) =>
      line(ctx, [
        [x, y + 0.65],
        [x + 0.25, y + 0.35],
        [x + 0.5, y + 0.65],
        [x + 0.75, y + 0.35],
        [x + 1, y + 0.65],
      ]),
  },
  {
    name: "Slate",
    color: "#4d5672",
    dark: "#2a3047",
    text: "#fff",
    mark: (ctx, x, y) => {
      line(ctx, [
        [x + 0.5, y + 0.25],
        [x + 0.5, y + 0.75],
      ]);
      line(ctx, [
        [x + 0.25, y + 0.5],
        [x + 0.75, y + 0.5],
      ]);
    },
  },
];
const paint = (slot: number) => paints[slot] as (typeof paints)[number];

/** Fill the pattern of a slot over an area that the caller clipped. */
function pattern(ctx: Context, slot: number, tiles: readonly Point[]) {
  // Light marks show on slate, and dark marks on every other colour.
  ctx.fillStyle = ctx.strokeStyle = slot === 7 ? "#ffffff70" : "#1b243850";
  ctx.lineWidth = 0.13;
  for (const { x, y } of tiles) paint(slot).mark(ctx, x, y);
}

/** Draw the colour, pattern and number of a slot on a small square canvas for the score list. */
export function swatch(canvas: HTMLCanvasElement, slot: number) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(canvas.width / 2, canvas.height / 2);
  ctx.beginPath();
  ctx.roundRect(0, 0, 2, 2, 0.45);
  ctx.fillStyle = paint(slot).color;
  ctx.fill();
  ctx.clip();
  pattern(ctx, slot, [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: 1, y: 1 },
  ]);
  number(ctx, slot, 1, 1, 1.4);
}

function number(ctx: Context, slot: number, x: number, y: number, size: number) {
  const { text, color } = paint(slot);
  ctx.font = `900 ${size}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // The outline keeps the number clear of the pattern.
  ctx.lineJoin = "round";
  ctx.lineWidth = size * 0.28;
  ctx.strokeStyle = color;
  ctx.strokeText(String(slot + 1), x, y + size * 0.06);
  ctx.fillStyle = text;
  ctx.fillText(String(slot + 1), x, y + size * 0.06);
}

/** The picture in tiles. The water and the edge of the quay go around the grid. */
export const picture = { width: 21.4, height: 17.2 };
const origin = { x: 0.7, y: 1.9 };

/** A fixed number from 0 to 1 for each tile, so the stones and spatters keep their shape. */
function grain(x: number, y: number, salt = 0) {
  const mixed = Math.imul(((x + 3) * 73856093) ^ ((y + 7) * 19349663) ^ ((salt + 1) * 83492791), 0x5bd1e995);
  return ((mixed ^ (mixed >>> 15)) >>> 0) / 4294967296;
}

function boat(ctx: Context, x: number, y: number, hull: string, sail: string | null) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = "#0b364e55";
  ctx.beginPath();
  ctx.ellipse(0, 0.42, 1.35, 0.16, 0, 0, turn);
  ctx.fill();
  if (sail) {
    ctx.fillStyle = "#6b4a32";
    ctx.fillRect(-0.05, -1.35, 0.1, 1.4);
    ctx.fillStyle = sail;
    ctx.beginPath();
    ctx.moveTo(0.1, -1.3);
    ctx.lineTo(0.95, -0.18);
    ctx.lineTo(0.1, -0.18);
    ctx.fill();
    ctx.fillStyle = "#fff6e0";
    ctx.beginPath();
    ctx.moveTo(-0.1, -1.05);
    ctx.lineTo(-0.7, -0.18);
    ctx.lineTo(-0.1, -0.18);
    ctx.fill();
  } else {
    ctx.fillStyle = "#fff6e0";
    ctx.fillRect(-0.55, -0.62, 0.95, 0.6);
    ctx.fillStyle = "#2b6d8f";
    ctx.fillRect(-0.42, -0.5, 0.28, 0.24);
    ctx.fillRect(0, -0.5, 0.28, 0.24);
  }
  ctx.fillStyle = hull;
  ctx.beginPath();
  ctx.moveTo(-1.3, -0.08);
  ctx.lineTo(1.35, -0.08);
  ctx.quadraticCurveTo(1.15, 0.42, 0.8, 0.45);
  ctx.lineTo(-0.95, 0.45);
  ctx.quadraticCurveTo(-1.25, 0.3, -1.3, -0.08);
  ctx.fill();
  ctx.fillStyle = "#ffffffcc";
  ctx.fillRect(-1.26, 0.03, 2.55, 0.09);
  ctx.restore();
}

function scenery(ctx: Context) {
  const { width, height } = picture;
  const water = ctx.createLinearGradient(0, 0, 0, height);
  water.addColorStop(0, "#3aa3b8");
  water.addColorStop(1, "#135a7c");
  ctx.fillStyle = water;
  ctx.fillRect(0, 0, width, height);

  boat(ctx, 3.4, 1.42, "#c8443f", "#ffd166");
  boat(ctx, 10.4, 1.3, "#2d5f8a", null);
  boat(ctx, 17.6, 1.42, "#37805a", "#ff9f7a");

  // The wall below the quay, with rubber fenders at the waterline.
  const [left, top] = [origin.x - 0.35, origin.y - 0.3];
  const [wide, tall] = [columns + 0.7, rows + 0.6];
  ctx.fillStyle = "#0b364e66";
  ctx.fillRect(left - 0.1, top + tall, wide + 0.2, 0.95);
  ctx.fillStyle = "#7c6a58";
  ctx.fillRect(left, top + tall - 0.3, wide, 0.95);
  ctx.strokeStyle = "#5d4e41";
  ctx.lineWidth = 0.05;
  for (let x = 0; x < 14; x++)
    ctx.strokeRect(left + (x * wide) / 14, top + tall + 0.02, wide / 14, x % 2 ? 0.63 : 0.34);
  for (const x of [3, 8, 13, 18]) {
    disc(ctx, origin.x + x, top + tall + 0.33, 0.2);
    ctx.strokeStyle = "#22262e";
    ctx.lineWidth = 0.17;
    ctx.stroke();
  }

  // The kerb and the paving.
  ctx.fillStyle = "#a08a70";
  ctx.beginPath();
  ctx.roundRect(left, top, wide, tall, 0.3);
  ctx.fill();
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++) {
      ctx.fillStyle = `hsl(38 ${26 + grain(x, y) * 8}% ${80 + grain(x, y, 1) * 7}%)`;
      ctx.fillRect(origin.x + x, origin.y + y, 1, 1);
    }
  ctx.strokeStyle = "#a08a7088";
  ctx.lineWidth = 0.05;
  for (let y = 0; y <= rows; y++)
    line(ctx, [
      [origin.x, origin.y + y],
      [origin.x + columns, origin.y + y],
    ]);
  for (let x = 0; x <= columns; x++)
    line(ctx, [
      [origin.x + x, origin.y],
      [origin.x + x, origin.y + rows],
    ]);

  // Ropes and bollards along the back edge.
  for (const [x, to] of [
    [4.6, 4.5],
    [9.4, 9.3],
    [16.4, 16.5],
  ] as const) {
    ctx.strokeStyle = "#f3e3b8";
    ctx.lineWidth = 0.08;
    line(ctx, [
      [x, origin.y - 0.25],
      [to, 1.5],
    ]);
    ctx.fillStyle = "#2c3444";
    ctx.beginPath();
    ctx.roundRect(x - 0.2, origin.y - 0.42, 0.4, 0.34, 0.1);
    ctx.fill();
  }
}

/** Draw all paint as wet shapes: tiles of one colour run together and their outer corners are round. */
function layPaint(ctx: Context, owners: string) {
  const at = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < columns && y < rows ? owners[y * columns + x] : undefined;
  for (let slot = 0; slot < slots; slot++) {
    const mine = String(slot);
    const tiles: Point[] = [];
    const shape = new Path2D();
    const drops = new Path2D();
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < columns; x++) {
        if (at(x, y) !== mine) continue;
        tiles.push({ x, y });
        const [n, e, s, w] = [at(x, y - 1), at(x + 1, y), at(x, y + 1), at(x - 1, y)].map(o => o === mine);
        const round = (a?: boolean, b?: boolean) => (a || b ? 0 : 0.36);
        shape.roundRect(x, y, 1, 1, [round(n, w), round(n, e), round(s, e), round(s, w)]);
        // Spatter only bare stone, so the owner of a painted tile stays clear.
        Object.values(moves).forEach((move, side) => {
          if (at(x + move.x, y + move.y) !== bare || grain(x, y, side + 2) > 0.45) return;
          const slide = grain(x, y, side + 6) * 0.7 - 0.35;
          const reach = 0.6 + grain(x, y, side + 10) * 0.12;
          const cx = x + 0.5 + move.x * reach + (move.x ? 0 : slide);
          const cy = y + 0.5 + move.y * reach + (move.y ? 0 : slide);
          const radius = 0.07 + grain(x, y, side + 14) * 0.08;
          drops.moveTo(cx + radius, cy);
          drops.arc(cx, cy, radius, 0, turn);
        });
      }
    if (!tiles.length) continue;
    ctx.save();
    ctx.translate(0, 0.07);
    ctx.fillStyle = paint(slot).dark;
    ctx.fill(shape);
    ctx.restore();
    ctx.fillStyle = paint(slot).color;
    ctx.fill(shape);
    ctx.fill(drops);
    ctx.save();
    ctx.clip(shape);
    pattern(ctx, slot, tiles);
    ctx.restore();
  }
}

function drawPot(ctx: Context, { x, y }: Point, time: number) {
  const pulse = 0.5 + Math.sin(time / 260) / 2;
  ctx.save();
  ctx.translate(x + 0.5, y + 0.5);
  disc(ctx, 0, 0, 0.72 + pulse * 0.12);
  ctx.fillStyle = "#ffffff66";
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 0.09;
  ctx.stroke();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.08;
  ctx.beginPath();
  ctx.arc(0, -0.2, 0.36, Math.PI, 0);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-0.42, -0.22);
  ctx.lineTo(0.42, -0.22);
  ctx.lineTo(0.32, 0.46);
  ctx.lineTo(-0.32, 0.46);
  ctx.closePath();
  ctx.fillStyle = "#f4f7fb";
  ctx.fill();
  ctx.stroke();
  // Four colours on the rim: the pot takes the colour of its finder.
  [0, 2, 3, 1].forEach((slot, i) => {
    ctx.fillStyle = paint(slot).color;
    ctx.fillRect(-0.4 + i * 0.2, -0.26, 0.2, 0.2 + (i % 2) * 0.18);
  });
  ctx.restore();
}

interface Figure extends Point {
  facing: Move;
}

/** The shadow of a painter and the roller that leads the way. */
function drawRoller(ctx: Context, slot: number, { x, y, facing }: Figure) {
  const { x: dx, y: dy } = moves[facing];
  ctx.save();
  ctx.translate(x + 0.5, y + 0.5);
  ctx.fillStyle = "#1b243844";
  ctx.beginPath();
  ctx.ellipse(0, 0.34, 0.6, 0.3, 0, 0, turn);
  ctx.fill();
  ctx.rotate(Math.atan2(dy, dx));
  ctx.fillStyle = ink;
  ctx.fillRect(0.4, -0.06, 0.4, 0.12);
  ctx.beginPath();
  ctx.roundRect(0.72, -0.46, 0.28, 0.92, 0.1);
  ctx.fillStyle = paint(slot).color;
  ctx.fill();
  ctx.lineWidth = 0.08;
  ctx.strokeStyle = ink;
  ctx.stroke();
  ctx.restore();
}

function drawPainter(ctx: Context, slot: number, { x, y }: Figure, you: boolean, time: number) {
  ctx.save();
  ctx.translate(x + 0.5, y + 0.5);
  if (you) {
    disc(ctx, 0, 0, 0.8);
    ctx.fillStyle = "#fff";
    ctx.fill();
  }
  disc(ctx, 0, 0, 0.6);
  ctx.fillStyle = paint(slot).color;
  ctx.fill();
  ctx.lineWidth = 0.1;
  ctx.strokeStyle = ink;
  ctx.stroke();
  number(ctx, slot, 0, 0, 0.95);
  if (you) {
    const lift = -1.02 - Math.abs(Math.sin(time / 300)) * 0.16;
    ctx.beginPath();
    ctx.moveTo(-0.38, lift - 0.42);
    ctx.lineTo(0.38, lift - 0.42);
    ctx.lineTo(0, lift);
    ctx.closePath();
    ctx.fillStyle = "#fff";
    ctx.lineWidth = 0.12;
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();
}

type Drop = Point & { dx: number; dy: number; size: number; slot: number; born: number };
type Ring = Point & { slot: number; born: number };
const dropMs = 420;
const ringMs = 520;

/**
 * Draw the quay on a canvas. All motion here is display state: painters glide to the tile that the view gives,
 * and fresh paint throws drops. With `still`, painters step from tile to tile and nothing else moves, so a
 * picture that would look the same is not drawn again.
 */
export function createScene(canvas: HTMLCanvasElement, tickMs: number) {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Paint the Quay requires a 2D canvas");
  const ctx = context;
  // The quay and the paint change much less often than the painters.
  const layer = document.createElement("canvas");
  const back = layer.getContext("2d") as Context;
  let layered: string | undefined;
  let figures: (Figure | undefined)[] = [];
  let before: View | undefined;
  let drops: Drop[] = [];
  let rings: Ring[] = [];
  let last = 0;
  // What the last still picture shows. It is undefined while pictures move.
  let shown: string | undefined;

  function resize(width: number, height: number) {
    canvas.width = width;
    canvas.height = height;
    // A new size clears the canvas, even if it equals the old one.
    shown = undefined;
  }

  function burst(view: View, time: number) {
    if (!before || before.owners === view.owners || view.round !== before.round) return;
    // A pot that went away under fresh paint burst there.
    for (const pot of before.pots) {
      if (view.pots.some(({ x, y }) => x === pot.x && y === pot.y)) continue;
      const owner = view.owners[pot.y * columns + pot.x];
      if (owner && owner !== bare) rings.push({ ...pot, slot: Number(owner), born: time });
    }
    for (let cell = 0; cell < view.owners.length; cell++) {
      const owner = view.owners[cell];
      if (!owner || owner === bare || owner === before.owners[cell] || drops.length > 240) continue;
      for (let i = 0; i < 4; i++) {
        const angle = Math.random() * turn;
        const reach = 0.5 + Math.random() * 0.9;
        drops.push({
          x: (cell % columns) + 0.5,
          y: Math.floor(cell / columns) + 0.5,
          dx: Math.cos(angle) * reach,
          dy: Math.sin(angle) * reach,
          size: 0.08 + Math.random() * 0.12,
          slot: Number(owner),
          born: time,
        });
      }
    }
  }

  function glide(view: View, time: number, still: boolean) {
    // A hidden page stops the frames. Then the painters jump to their tiles.
    const ticks = (time - last) / tickMs;
    figures = view.players.map((player, slot) => {
      if (!player.active) return undefined;
      const from = figures[slot];
      const { x, y } = player;
      const [dx, dy] = [x - (from?.x ?? x), y - (from?.y ?? y)];
      const away = Math.hypot(dx, dy);
      const facing: Move = !away
        ? (from?.facing ?? "down")
        : Math.abs(dx) > Math.abs(dy)
          ? dx > 0
            ? "right"
            : "left"
          : dy > 0
            ? "down"
            : "up";
      const share = still || !from || away > 3 ? 1 : Math.min(1, (Math.max(1, away) * ticks) / (away || 1));
      return { x: x - dx * (1 - share), y: y - dy * (1 - share), facing };
    });
    last = time;
  }

  function draw(view: View | undefined, you: number, now: number, still: boolean) {
    if (!canvas.width || !canvas.height) return;
    // Each snapshot is a new object, so compare what the picture uses. The clock is not part of it.
    const next = still ? JSON.stringify([you, view?.owners, view?.players, view?.pots]) : undefined;
    if (still && next === shown) return;
    shown = next;
    const scale = canvas.width / picture.width;
    const key = `${canvas.width} ${canvas.height} ${view?.owners}`;
    if (layered !== key) {
      layered = key;
      layer.width = canvas.width;
      layer.height = canvas.height;
      back.scale(scale, scale);
      scenery(back);
      back.translate(origin.x, origin.y);
      if (view) layPaint(back, view.owners);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
    ctx.scale(scale, scale);
    const time = still ? 0 : now;

    // Short waves on the open water.
    ctx.strokeStyle = "#ffffff66";
    ctx.lineWidth = 0.07;
    for (let i = 0; i < 9; i++) {
      const x = (i * 2.6 + 0.7 + Math.sin(time / 1400 + i) * 0.25) % picture.width;
      const y = i % 2 ? 0.35 : 0.85;
      ctx.beginPath();
      ctx.arc(x, y, 0.3, Math.PI * 0.2, Math.PI * 0.8);
      ctx.stroke();
    }
    ctx.translate(origin.x, origin.y);
    if (!view) {
      before = undefined;
      figures = [];
      return;
    }
    if (still) drops = rings = [];
    else burst(view, now);
    glide(view, now, still);
    before = view;

    for (const pot of view.pots) drawPot(ctx, pot, time);
    rings = rings.filter(({ born }) => now - born < ringMs);
    for (const { x, y, slot, born } of rings) {
      const age = (now - born) / ringMs;
      disc(ctx, x + 0.5, y + 0.5, 0.6 + age * 1.9);
      ctx.globalAlpha = 1 - age;
      ctx.lineWidth = 0.5 * (1 - age) + 0.05;
      ctx.strokeStyle = paint(slot).color;
      ctx.stroke();
    }
    drops = drops.filter(({ born }) => now - born < dropMs);
    for (const { x, y, dx, dy, size, slot, born } of drops) {
      const age = (now - born) / dropMs;
      disc(ctx, x + dx * age, y + dy * age - Math.sin(age * Math.PI) * 0.5, size * (1 - age * 0.6));
      ctx.globalAlpha = 1 - age * age;
      ctx.fillStyle = paint(slot).color;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // Every roller goes below every painter, so all numbers stay in view.
    figures.forEach((figure, slot) => {
      if (figure) drawRoller(ctx, slot, figure);
    });
    // Draw this player last, so no rival can cover them.
    const order = figures.map((_, slot) => slot).sort((a, b) => Number(a === you) - Number(b === you));
    for (const slot of order) {
      const figure = figures[slot];
      if (figure) drawPainter(ctx, slot, figure, slot === you, time);
    }
  }
  return { draw, resize };
}
