import type { State, Point } from "./game.ts";

const palette: Record<string, string> = {
  k: "#171421",
  w: "#fff2c9",
  a: "#ff9a40",
  r: "#c04427",
  b: "#91d3ed",
  d: "#437799",
  p: "#f38ca0",
  v: "#844894",
  m: "#d081da",
  y: "#ffe65b",
  g: "#57ffd2",
};
const fox = [
  "kk.......kk",
  "kak.....kak",
  "kawk...kwak",
  "karaakkarak",
  ".kaaaaaaak.",
  "kaakaaakaak",
  "kwwwwkwwwwk",
  ".kwwwwwwwk.",
  "..krrrrrk..",
  "wkkaawaak..",
  "karkwwwak..",
  ".kkakkkak..",
];
const hare = [
  "..kk...kk..",
  ".kwpk.kpwk.",
  ".kwpk.kpwk.",
  ".kbwkkwbk..",
  ".kwwwwwwk..",
  "kbwkwwwkwbk",
  "kbwwwpwwwbk",
  ".kbwwwwwbk.",
  "..kdddddk..",
  "..kbwwwbk..",
  "..kbwwwbkkw",
  "..kwkkkwk..",
];
const bat = [
  "....k...k....",
  "k...kvvvk...k",
  "kk.kvvvvvk.kk",
  "kmkvyvvvyvkmk",
  "kvkvvppvvkvvk",
  "k.kvvvvvvvk.k",
  "...k.kkk.k...",
];
const lamp = ["..kkk..", ".k...k.", "kkkkkkk", ".kayay.", ".kywyk.", ".kywyk.", ".kaayk.", "kkkkkkk"];
const tile = 24;
function painter(c: CanvasRenderingContext2D) {
  return function box(x: number, y: number, w: number, h: number, color: string) {
    c.fillStyle = color;
    c.fillRect(x, y, w, h);
  };
}

/** Draw the floor and the walls. They change only with a new floor or a broken wall, so the client keeps the picture. */
export function paintMasonry(c: CanvasRenderingContext2D, s: Pick<State, "walls" | "floor">) {
  const box = painter(c);
  const masonry = new Set(s.walls.map(p => p.y * 17 + p.x));
  for (let row = 0; row < 11; row++)
    for (let col = 0; col < 17; col++) {
      const x = col * tile,
        y = row * tile,
        i = row * 17 + col;
      let seed = (i + 41) * 7919 + s.floor;
      function rand(max: number) {
        seed = (seed * 16807) % 2147483647;
        return seed % max;
      }
      const wall = masonry.has(i);
      box(x, y, 24, 24, "#111821");
      if (wall) {
        box(x + 1, y + 1, 23, 22, "#243139");
        box(x + 1, y + 14, 22, 2, "#16242c");
        box(x + rand(13) + 5, y + 16, 2, 7, "#17252b");
        box(x + 1, y + 1, 23, 12, "#40575a");
        box(x + 2, y + 1, 20, 2, "#708477");
        box(x + 3, y + 12, 19, 1, "#314344");
        for (let j = 0; j < 9; j++) box(x + rand(20), y + rand(10), rand(4) + 1, 2, "#51685d");
        if (rand(3) !== 1) {
          for (let j = 0; j < 11; j++) {
            const a = x + rand(21),
              b = y + rand(6);
            box(a, b, 4, rand(10) + 2, "#254f40");
            box(a, b, 4, 3, "#49845a");
            box(a, b, 2, 1, "#9fbd61");
          }
        }
        if (!masonry.has(i + 17)) box(x, y + 24, 24, 4, "#0e1721");
      } else {
        box(x + 1, y + 1, 23, 23, rand(2) ? "#283440" : "#2c3944");
        box(x + 2, y + 1, 21, 1, "#394753");
        for (let j = 0; j < 8; j++) box(x + rand(21), y + rand(22), 3, 2, rand(2) ? "#34434d" : "#23303c");
        if (masonry.has(i - 17)) box(x, y, 24, 5, "#10192488");
        if (rand(4) === 0) for (let j = 0; j < 5; j++) box(x + rand(16), y + rand(18), 2, 4, "#507356");
      }
    }
}

/** Draw everything on the masonry. `players` are the drawn positions, on the way to the tiles in the state. */
export function paint(
  c: CanvasRenderingContext2D,
  masonry: CanvasImageSource,
  s: State,
  slot: number,
  frame: number,
  players: readonly Point[] = s.players,
) {
  const box = painter(c);
  function glow(x: number, y: number, r: number, color: string) {
    const light = c.createRadialGradient(x, y, 0, x, y, r);
    light.addColorStop(0, color);
    light.addColorStop(1, "transparent");
    c.fillStyle = light;
    c.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  function sprite(rows: string[], x: number, y: number, scale = 2) {
    rows.forEach((row, j) => {
      for (const [i, key] of [...row].entries()) {
        const color = palette[key];
        if (color) box(x + i * scale, y + j * scale, scale, scale, color);
      }
    });
  }
  function at(p: Point) {
    // Whole canvas pixels keep the sprites sharp between two tiles.
    return [Math.round(p.x * tile) + 12, Math.round(p.y * tile) + 12] as const;
  }
  c.drawImage(masonry, 0, 0);
  if (s.secret) {
    const [x, y] = at(s.secret);
    for (let j = 0; j < 5; j++) box(x + (j % 2) * 2, y - 9 + j * 3, 3, 4, "#f0bd67");
  }
  for (const p of s.plates) {
    const [x, y] = at(p);
    const on = s.open || s.players.some(a => a.x === p.x && a.y === p.y);
    const color = on ? "#7dffb8" : "#7aebff";
    glow(x, y, 32, on ? "#3eff8f77" : "#42bbff66");
    box(x - 10, y - 8, 20, 18, "#101c29");
    box(x - 9, y - 8, 18, 15, color);
    box(x - 7, y - 6, 14, 11, "#24445a");
    for (let j = -4; j <= 4; j++) box(x - 4 + Math.abs(j), y + j, 9 - 2 * Math.abs(j), 1, color);
  }
  for (const p of s.traps) {
    const [x, y] = at(p);
    box(x - 10, y - 4, 20, 11, "#481b32");
    for (const a of [-7, 0, 7])
      for (let j = 0; j < 5; j++)
        box(x + a - 2 + (j >> 1), y + 4 - 2 * j, 5 - 2 * (j >> 1), 2, j < 3 ? "#df4858" : "#ffc0ac");
  }
  for (const p of s.treasure) {
    const [x, y] = at(p);
    glow(x, y, 23, "#ffaf1477");
    box(x - 8, y - 5, 16, 12, "#623120");
    box(x - 7, y - 6, 14, 11, "#d4771d");
    for (const a of [-6, 3]) box(x + a, y - 6, 3, 11, "#ffd152");
    box(x - 8, y - 2, 16, 2, "#512330");
    box(x - 2, y - 2, 4, 4, "#fff49b");
    box(x + 5, y - 11 + frame, 1, 5, "#fff");
    box(x + 3, y - 9 + frame, 5, 1, "#fff");
  }
  const [ex, ey] = at(s.exit);
  box(ex - 11, ey - 8, 22, 18, "#98876a");
  box(ex - 8, ey - 12, 16, 22, "#c5ad7e");
  box(ex - 7, ey - 7, 14, 17, s.open ? "#99ffdc" : "#140f26");
  if (!s.open) for (let j = -5; j <= 5; j += 5) box(ex + j, ey - 7, 2, 17, "#786579");
  glow(ex, ey, 30, s.open ? "#56ffbc99" : "#fc935733");
  for (const p of s.enemies) {
    const [x, y] = at(p);
    sprite(bat, x - 13, y - 8 + frame);
  }
  for (const x of [36, 204, 372])
    for (const y of [14, 250]) {
      glow(x, y, 43, "#ff8a2288");
      sprite(lamp, x - 3, y - 4);
    }
  const [a, b] = players;
  if (!a || !b) return;
  const [lx, ly] = at({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  // Two players on one tile stand apart. They reach that place while they walk together.
  const apart = 7 * Math.max(0, 1 - Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)));
  glow(lx, ly, 84, "#ffc03b66");
  c.strokeStyle = "#ffe99588";
  c.setLineDash([2, 3]);
  c.beginPath();
  c.moveTo(...at(a));
  c.lineTo(...at(b));
  c.stroke();
  sprite(lamp, lx - 3, ly - 6);
  s.players.forEach((p, index) => {
    const [cx, y] = at(index ? b : a),
      x = cx + Math.round(index ? apart : -apart);
    box(x - 9, y + 8, 18, 4, "#10131daa");
    if (p.hp) sprite(index ? hare : fox, x - 11, y - 14 - frame);
    else {
      box(x - 2, y - 7, 5, 16, "#ff7483");
      box(x - 7, y - 2, 15, 5, "#ff7483");
    }
    if (index === slot) for (let j = 0; j < 4; j++) box(x - 4 + j, y - 22 + j, 9 - 2 * j, 1, "#fff3ac");
  });
}
