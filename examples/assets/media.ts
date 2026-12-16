// Write small synthetic media for the asset example: two PNG images, a TrueType font and a WAV clip.
// Usage from the checkout: node examples/assets/media.ts GAME_DIRECTORY
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

type Pixel = [red: number, green: number, blue: number, alpha: number];

/** Encode an 8-bit RGBA PNG. */
export function png(width: number, height: number, pixel: (x: number, y: number) => Pixel) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 4 + 1) + 1 + x * 4);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A 32 × 32 wren. */
export function wren() {
  return png(32, 32, (x, y) => {
    const body = (x - 14) ** 2 + (y - 18) ** 2 <= 100;
    const tail = x >= 2 && x <= 8 && y >= 6 && y <= 14 && x - 2 >= (14 - y) / 2;
    if ((x - 18) ** 2 + (y - 14) ** 2 <= 2) return [21, 21, 46, 255];
    if (x >= 24 && x <= 28 && Math.abs(y - 16) <= (28 - x) / 2) return [255, 184, 56, 255];
    if (body && y > 20 && x > 9) return [233, 200, 150, 255];
    if (body || tail) return [150, 98, 60, 255];
    return [0, 0, 0, 0];
  });
}

/** Four 16 × 16 lamp frames in one row. Each frame glows brighter than the last. */
export function lamps() {
  const colors: Pixel[] = [
    [196, 120, 40, 255],
    [232, 160, 56, 255],
    [255, 200, 90, 255],
    [255, 236, 170, 255],
  ];
  return png(64, 16, (x, y) => {
    const frame = Math.floor(x / 16);
    const distance = (x - frame * 16 - 7.5) ** 2 + (y - 7.5) ** 2;
    return distance <= (4 + frame) ** 2 ? (colors[frame] as Pixel) : [0, 0, 0, 0];
  });
}

/** A TrueType font that maps U+2726 (✦) to a four-point star. */
export function starFont(family = "Last Light Icons") {
  const u16 = (...values: number[]) => {
    const data = Buffer.alloc(values.length * 2);
    values.forEach((value, index) => {
      data.writeUInt16BE(value & 0xffff, index * 2);
    });
    return data;
  };
  const u32 = (...values: number[]) => {
    const data = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => {
      data.writeUInt32BE(value >>> 0, index * 4);
    });
    return data;
  };
  const points = [
    [350, 700],
    [430, 430],
    [700, 350],
    [430, 270],
    [350, 0],
    [270, 270],
    [0, 350],
    [270, 430],
  ] as const;
  const deltas = (axis: 0 | 1) =>
    points.map((point, index) => point[axis] - (points[index - 1]?.[axis] ?? 0));
  const glyph = Buffer.concat([
    u16(1, 0, 0, 700, 700, points.length - 1, 0),
    Buffer.alloc(points.length, 1),
    u16(...deltas(0)),
    u16(...deltas(1)),
  ]);
  const names = [family, "Regular", family + " Regular", family, "Version 1.000", family.replaceAll(" ", "")];
  const strings = names.map(text => Buffer.from(text, "utf16le").swap16());
  let offset = 0;
  const records = strings.map((text, index) => {
    const record = u16(3, 1, 0x409, index + 1, text.length, offset);
    offset += text.length;
    return record;
  });
  const tables: Record<string, Buffer> = {
    "OS/2": Buffer.concat([
      u16(4, 700, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0),
      Buffer.alloc(10 + 16),
      Buffer.from("SWRN", "latin1"),
      u16(0x40, 0x2726, 0x2726, 800, -200, 0, 800, 200),
      u32(1, 0),
      u16(500, 700, 0, 0x20, 1),
    ]),
    cmap: Buffer.concat([
      u16(0, 1, 3, 1),
      u32(12),
      u16(4, 32, 0, 4, 4, 1, 0, 0x2726, 0xffff, 0, 0x2726, 0xffff, 1 - 0x2726, 1, 0, 0),
    ]),
    glyf: glyph,
    head: Buffer.concat([
      u32(0x10000, 0x10000, 0, 0x5f0f3cf5),
      u16(3, 1000),
      Buffer.alloc(16),
      u16(0, 0, 700, 700, 0, 8, 2, 0, 0),
    ]),
    hhea: Buffer.concat([u32(0x10000), u16(800, -200, 0, 700, 0, 0, 700, 1, 0, 0, 0, 0, 0, 0, 0, 2)]),
    hmtx: u16(500, 0, 700, 0),
    loca: u16(0, 0, glyph.length / 2),
    maxp: Buffer.concat([u32(0x10000), u16(2, points.length, 1, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0)]),
    name: Buffer.concat([u16(0, names.length, 6 + names.length * 12), ...records, ...strings]),
    post: Buffer.concat([u32(0x30000, 0), u16(-100, 50), u32(0, 0, 0, 0, 0)]),
  };
  const tags = Object.keys(tables).sort();
  const pad = (data: Buffer) => Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
  const sum = (data: Buffer) => {
    let total = 0;
    const padded = pad(data);
    for (let index = 0; index < padded.length; index += 4) total = (total + padded.readUInt32BE(index)) >>> 0;
    return total;
  };
  const power = 2 ** Math.floor(Math.log2(tags.length));
  const directory = [
    u32(0x10000),
    u16(tags.length, power * 16, Math.log2(power), (tags.length - power) * 16),
  ];
  let position = 12 + tags.length * 16;
  const bodies: Buffer[] = [];
  for (const tag of tags) {
    const data = tables[tag] as Buffer;
    directory.push(Buffer.from(tag, "latin1"), u32(sum(data), position, data.length));
    bodies.push(pad(data));
    position += pad(data).length;
  }
  const font = Buffer.concat([...directory, ...bodies]);
  const head =
    12 + tags.length * 16 + bodies.slice(0, tags.indexOf("head")).reduce((n, b) => n + b.length, 0);
  font.writeUInt32BE((0xb1b0afba - sum(font)) >>> 0, head + 8);
  return font;
}

/** A quarter-second 880 Hz chime as 16-bit mono PCM at 24 kHz. */
export function chime() {
  const rate = 24_000;
  const samples = rate / 4;
  const data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0, "latin1");
  data.writeUInt32LE(36 + samples * 2, 4);
  data.write("WAVEfmt ", 8, "latin1");
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36, "latin1");
  data.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    const fade = 1 - index / samples;
    data.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * 880 * index) / rate) * 12_000 * fade),
      44 + index * 2,
    );
  }
  return data;
}

/** Write the four files that examples/assets/assets.json declares. */
export function writeMedia(directory: string) {
  mkdirSync(join(directory, "assets"), { recursive: true });
  writeFileSync(join(directory, "assets/wren.png"), wren());
  writeFileSync(join(directory, "assets/lamps.png"), lamps());
  writeFileSync(join(directory, "assets/star.ttf"), starFont());
  writeFileSync(join(directory, "assets/chime.wav"), chime());
}

if (import.meta.main) {
  const [directory] = process.argv.slice(2);
  if (!directory) {
    console.error("Usage: node examples/assets/media.ts GAME_DIRECTORY");
    process.exitCode = 2;
  } else writeMedia(directory);
}
