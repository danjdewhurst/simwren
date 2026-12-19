type Point = { x: number; y: number };
type Item = Point & { id: number };

// The origin is tile (0,0)'s centre in CSS pixels.
export function isometric(origin: Point, halfWidth: number) {
  if (![origin.x, origin.y, halfWidth].every(Number.isFinite) || halfWidth <= 0)
    throw new RangeError("Expected finite origin and positive half-width");
  function project({ x, y }: Point) {
    return { x: origin.x + (x - y) * halfWidth, y: origin.y + ((x + y) * halfWidth) / 2 };
  }
  function tile(point: Point) {
    const a = (point.x - origin.x) / halfWidth / 2;
    const b = (point.y - origin.y) / halfWidth;
    return { x: Math.floor(b + a + 0.5), y: Math.floor(b - a + 0.5) };
  }
  // Split wide props into tile-sized faces. Use a persistent ID to break depth ties.
  function order<T extends Item>(items: readonly T[]) {
    return items.toSorted((a, b) => a.x + a.y - (b.x + b.y) || a.id - b.id);
  }
  function hidden<T extends Item>(
    ordered: readonly T[],
    actor: T,
    covers: (item: T, anchor: Point) => boolean,
  ) {
    const index = ordered.indexOf(actor);
    if (index < 0) throw new RangeError("Actor missing from draw order");
    const anchor = project(actor);
    return ordered.some((item, i) => i > index && covers(item, anchor));
  }
  return { project, tile, order, hidden };
}
