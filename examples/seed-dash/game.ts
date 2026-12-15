import type { Game } from "../../src/game.ts";

export const columns = 13,
  rows = 9,
  goal = 5;
export type Point = { x: number; y: number };
type Bird = Point & { score: number; target: Point };
export type Field = { tick: number; resetIn: number; birds: Bird[]; seed: Point; winner: number | null };

function bird(x: number): Bird {
  return { x, y: 4, score: 0, target: { x, y: 4 } };
}

function move(bird: Bird, target = bird.target): Bird {
  const dx = Math.sign(target.x - bird.x);
  const dy = dx ? 0 : Math.sign(target.y - bird.y);
  return { ...bird, x: bird.x + dx, y: bird.y + dy, target };
}

function same(a: Point, b: Point) {
  return a.x === b.x && a.y === b.y;
}

// Walk a repeatable sequence of cells. Skip occupied cells.
function nextSeed(seed: Point, birds: Bird[]): Point {
  let index = seed.y * columns + seed.x;
  do {
    index = (index + 47) % (columns * rows);
    seed = { x: index % columns, y: Math.floor(index / columns) };
  } while (birds.some(b => same(seed, b)));
  return seed;
}

export const game: Game<Field, Point> = {
  slots: 2,
  tickMs: 125,
  initial: () => ({
    tick: 0,
    resetIn: 0,
    birds: [bird(1), bird(11)],
    seed: { x: 6, y: 4 },
    winner: null,
  }),
  accepts(value): value is Point {
    if (!value || typeof value !== "object") return false;
    const { x, y } = value as Point;
    return (
      Number.isInteger(x) &&
      x >= 0 &&
      x < columns &&
      Number.isInteger(y) &&
      y >= 0 &&
      y < rows &&
      Object.keys(value).length === 2
    );
  },
  // Signed zero names the same tile. Store the form that survives JSON serialization.
  normalizeInput: ({ x, y }) => ({ x: x === 0 ? 0 : x, y: y === 0 ? 0 : y }),
  step(state, inputs) {
    if (state.winner !== null) {
      return state.resetIn === 1
        ? this.initial()
        : { ...state, tick: state.tick + 1, resetIn: state.resetIn - 1 };
    }
    const birds = state.birds.map((b, i) => move(b, inputs[i] ?? undefined));
    const arrivals = birds.filter(b => same(b, state.seed));
    // Simultaneous arrivals share the seed. A tie at the goal goes to sudden death.
    for (const b of arrivals) b.score++;
    const best = Math.max(...birds.map(b => b.score));
    const won = best >= goal && birds.filter(b => b.score === best).length === 1;
    return {
      tick: state.tick + 1,
      resetIn: won ? 24 : 0,
      birds,
      seed: arrivals.length ? nextSeed(state.seed, birds) : state.seed,
      winner: won ? birds.findIndex(b => b.score === best) : null,
    };
  },
};
