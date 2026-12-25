type Point = { readonly x: number; readonly y: number };

/**
 * Move a drawn position toward `to`, at most one tile per tick on each axis. A position more than 1.5 tiles away
 * jumps there. One call counts at most 100 ms, so a hidden tab does not come back with a long step.
 */
export function glide(from: Point, to: Point, elapsedMs: number, tickMs: number): Point {
  const dx = to.x - from.x,
    dy = to.y - from.y;
  if (Math.max(Math.abs(dx), Math.abs(dy)) > 1.5) return { x: to.x, y: to.y };
  const step = Math.min(Math.max(elapsedMs, 0), 100) / tickMs;
  const axis = (at: number, target: number, distance: number) =>
    Math.abs(distance) <= step ? target : at + Math.sign(distance) * step;
  return { x: axis(from.x, to.x, dx), y: axis(from.y, to.y, dy) };
}

/** Keep the drawn position of each player between animation frames. This is display state: the rules never see it. */
export function tileGlide(tickMs: number) {
  const drawn = new Map<string | number, Point>();
  let scene = "";
  let tick = 0;
  return {
    /** Call this for each snapshot. After a new `next` scene or an earlier tick, players start on their latest tiles. */
    receive(next: string, nextTick: number) {
      if (next !== scene || nextTick < tick) drawn.clear();
      scene = next;
      tick = nextTick;
    },
    /** Move one player toward its latest tile and return the position to draw. */
    move(id: string | number, to: Point, elapsedMs: number) {
      const at = glide(drawn.get(id) ?? to, to, elapsedMs, tickMs);
      drawn.set(id, at);
      return at;
    },
    clear: () => drawn.clear(),
  };
}
