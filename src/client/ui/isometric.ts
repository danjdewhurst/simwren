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
    const dx = (point.x - origin.x) / 2;
    const dy = point.y - origin.y;
    // Subtract pixel offsets before division. Fractional zoom and pan can still
    // lose a few ulps when a projected edge is mapped back to its tile.
    const tolerance = Math.min(
      1e-8,
      (4 *
        Number.EPSILON *
        Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(origin.x), Math.abs(origin.y))) /
        halfWidth,
    );
    const index = (offset: number) => {
      const pixels = dy + offset;
      const units = Number.isFinite(pixels) ? pixels / halfWidth : dy / halfWidth + offset / halfWidth;
      return Math.round(units + tolerance) + 0;
    };
    return { x: index(dx), y: index(-dx) };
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
