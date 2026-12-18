import { size, width, depth, type Site } from "../terrain/landscape.ts";

export const columns = width / size,
  count = (columns * depth) / size,
  side = size + 1,
  pixels = side * 8;
export const groundBytes = side * side * 9,
  imageBytes = pixels * pixels * 4;
export const tileBytes = groundBytes + imageBytes;
export function owner({ x, z }: Site) {
  return (
    Math.min(columns - 1, Math.floor(x / size)) + columns * Math.min(depth / size - 1, Math.floor(z / size))
  );
}
export function origin(id: number) {
  return { x: (id % columns) * size, z: Math.floor(id / columns) * size };
}
export function nearest(p: Site, limit: number, target = p) {
  function distance(id: number) {
    if (id === owner(p)) return -2;
    if (id === owner(target)) return -1;
    const { x, z } = origin(id);
    return Math.max(x - p.x, 0, p.x - x - size + 1) ** 2 + Math.max(z - p.z, 0, p.z - z - size + 1) ** 2;
  }
  return Array.from({ length: count }, (_, id) => id)
    .sort((a, b) => distance(a) - distance(b))
    .slice(0, limit);
}

export type Region = { ground: DataView; image: ImageData; receipt: string };
async function part(path: string, length: number, signal: AbortSignal) {
  const response = await fetch(path, { signal, cache: "no-store" });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(path);
  }
  const reader = response.body.getReader();
  const bytes = new ArrayBuffer(length + 16);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.byteLength) {
      await reader.cancel();
      throw new Error(path);
    }
    new Uint8Array(bytes, offset, value.length).set(value);
    offset += value.length;
  }
  if (offset !== bytes.byteLength) throw new Error(path);
  return {
    bytes,
    key: Array.from(new Uint8Array(bytes, length), v => v.toString(16).padStart(2, "0")).join(""),
  };
}
export async function load(id: number, signal: AbortSignal): Promise<Region> {
  const ground = await part("/ground/" + id, groundBytes, signal);
  const texture = await part("/shade/" + id, imageBytes, signal);
  return {
    ground: new DataView(ground.bytes, 0, groundBytes),
    image: new ImageData(new Uint8ClampedArray(texture.bytes, 0, imageBytes), pixels),
    receipt: ground.key + texture.key,
  };
}

// Reserve one complete pair per active request. A cancelled job keeps its
// concurrency slot until it settles, even if its loader ignores abort.
export class Cache {
  readonly ready = new Map<number, Region>();
  readonly failed = new Set<number>();
  readonly active = new Map<number, AbortController>();
  wanted: number[] = [];
  peak = 0;
  constructor(read: typeof load = load) {
    this.read = read;
  }
  private read: typeof load;
  focus(ids: number[]) {
    this.wanted = ids;
    for (const id of this.ready.keys()) if (!ids.includes(id)) this.ready.delete(id);
    for (const id of this.failed) if (!ids.includes(id)) this.failed.delete(id);
    for (const [id, job] of this.active) if (!ids.includes(id)) job.abort();
    this.pump();
  }
  retry() {
    this.failed.clear();
    this.pump();
  }
  private pump() {
    for (const id of this.wanted) {
      if (this.active.size >= Math.min(3, this.wanted.length - this.ready.size)) break;
      if (this.ready.has(id) || this.failed.has(id) || this.active.has(id)) continue;
      const job = new AbortController();
      this.active.set(id, job);
      const timer = setTimeout(() => job.abort("timeout"), 5000);
      this.read(id, job.signal)
        .then(region => {
          if (!job.signal.aborted) {
            this.ready.set(id, region);
            this.peak = Math.max(this.peak, this.ready.size * (tileBytes + 32));
          }
        })
        .catch(() => {
          if (!job.signal.aborted) this.failed.add(id);
        })
        .finally(() => {
          clearTimeout(timer);
          if (job.signal.reason === "timeout" && this.wanted.includes(id)) this.failed.add(id);
          this.active.delete(id);
          this.pump();
        });
    }
  }
}
