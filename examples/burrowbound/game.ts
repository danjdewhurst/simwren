import type { Game } from "../../src/game.ts";

export type Point = { x: number; y: number };
export type Input = "up" | "down" | "left" | "right" | "act" | "restart";
export type State = {
  tick: number;
  seed: number;
  floor: number;
  players: (Point & { hp: number })[];
  walls: Point[];
  secret: Point | null;
  plates: Point[];
  open: boolean;
  exit: Point;
  traps: Point[];
  enemies: Point[];
  treasure: Point[];
  gold: number;
  rank: number;
  outcome: "won" | "lost" | null;
};

export const limit = 4000,
  tether = 6;
const point = (x: number, y: number) => ({ x, y });
export const moves = { up: point(0, -1), down: point(0, 1), left: point(-1, 0), right: point(1, 0) };

function distance(a: Point, b: Point) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function has(tiles: Point[], target: Point) {
  return tiles.some(tile => distance(tile, target) === 0);
}

// Keep two traversable lanes through every layout. Only enemies can block them.
function chamber(seed: number, floor: number, rank: number) {
  let variant = (seed + floor * 971) >>> 0;
  function choose(count: number) {
    variant = (Math.imul(variant, 1664525) + 1013904223) >>> 0;
    return Math.floor((variant / 2 ** 32) * count);
  }
  const center = 7 + choose(4);
  const north = choose(2) === 0;
  const alcove = north ? 1 : 9;
  const secret = point(center, north ? 2 : 8);
  const walls = [secret, point(center - 1, alcove), point(center + 1, alcove)];
  for (let x = 0; x <= 16; x++) walls.push(point(x, 0), point(x, 10));
  for (let y = 1; y <= 9; y++) walls.push(point(0, y), point(16, y));
  for (const y of [2, 8]) {
    walls.push(point(3, y), point(4, y), point(13, y), point(center - 1, y), point(center + 1, y));
    const edge = y === 2 ? 1 : 9;
    const inner = y === 2 ? 3 : 7;
    walls.push(point(choose(2) ? 3 : 4, inner), point(choose(2) ? 12 : 13, inner));
    if (choose(2)) walls.push(point(4, edge), point(12, y));
    else walls.push(point(5, y), point(13, edge));
  }
  walls.push(point(center, 5));
  if (floor >= 3) walls.push(point(3, 5), point(13, 5));
  const traps = [
    point(5, 5),
    point(center - 1, 3),
    point(center + 1, 7),
    point(12, 5),
    point(14, 10 - alcove),
  ];
  if (floor >= 2) traps.push(point(1 + choose(2), 10 - alcove));
  if (floor >= 4) traps.push(point(14 + choose(2), alcove), point(center === 7 ? 6 : center - 2, 5));
  const enemies = [point(5, north ? 4 : 6), point(12, north ? 6 : 4)];
  if (floor >= 2) enemies.push(point(center, 10 - alcove));
  if (floor >= 3) enemies.push(point(6, north ? 6 : 4));
  if (floor >= 4) enemies.push(point(13, north ? 4 : 6));
  if (floor === 5) enemies.push(point(14, 5));
  const hp = 3 + rank;
  return {
    floor,
    players: [
      { x: 2, y: 4, hp },
      { x: 2, y: 6, hp },
    ],
    walls,
    secret,
    plates: [point(center, 3), point(center, 7)],
    open: false,
    exit: point(15, 5),
    traps,
    enemies,
    treasure: [point(4, 4), point(11, 6), point(1 + choose(2), alcove), point(15, 10 - alcove)],
  };
}

export function initial(seed: number, rank = 0): State {
  return { seed, rank, tick: 0, gold: 0, outcome: null, ...chamber(seed, 1, rank) };
}

export const game: Game<State, Input> = {
  slots: 2,
  tickMs: 150,
  requireFullRoom: true,
  initial: () => initial(1),
  accepts(value): value is Input {
    return (
      typeof value === "string" && (value === "act" || value === "restart" || Object.hasOwn(moves, value))
    );
  },
  legal(state, _slot, input) {
    return (input === "restart") === (state.outcome !== null);
  },
  step(state, inputs) {
    if (state.outcome) {
      return inputs.includes("restart")
        ? initial((state.seed + 1) >>> 0, Math.min(3, state.rank + Math.floor(state.gold / 5)))
        : { ...state };
    }
    const next = { ...state, tick: state.tick + 1 };
    const actors = state.players.filter((player, i) => player.hp > 0 && inputs[i] === "act");
    const reached = (tile: Point) => actors.some(actor => distance(tile, actor) <= 1);
    next.enemies = state.enemies.filter(enemy => !reached(enemy));
    const secret = state.secret;
    if (secret && reached(secret)) {
      const { x, y } = secret;
      next.walls = state.walls.filter(wall => distance(wall, secret) !== 0);
      next.secret = null;
      next.treasure = [...state.treasure, point(x, y === 2 ? 1 : 9)];
    }

    const players = state.players.map((player, i) => {
      const input = inputs[i];
      if (!player.hp) {
        const revived =
          reached(player) || (state.rank > 0 && actors.some(actor => distance(actor, player) <= 2));
        return { ...player, hp: revived ? 2 : 0 };
      }
      if (!input || input === "act" || input === "restart") return { ...player };
      const delta = moves[input];
      const target = point(player.x + delta.x, player.y + delta.y);
      if (has(next.walls, target) || (!state.open && !distance(target, state.exit))) return { ...player };
      if (has(next.enemies, target)) return { ...player, hp: player.hp - 1 };
      return { ...target, hp: player.hp - Number(has(state.traps, target)) };
    });
    // Cancel both moves together so a taut tether never favours one slot.
    const [a, b] = players;
    // A survivor may need to detour around a wall to reach a fallen partner.
    if (a && b && (state.players.some(p => !p.hp) || distance(a, b) <= tether)) next.players = players;
    // Allow one command to counterattack after first contact.
    if (next.tick % 8 === 0) {
      next.players = next.players.map((player, i) => {
        const before = state.players[i];
        if (!before || player.hp !== before.hp || !player.hp) return player;
        const bitten = next.enemies.some(
          enemy => distance(before, enemy) === 1 && distance(player, enemy) === 1,
        );
        return bitten ? { ...player, hp: player.hp - 1 } : player;
      });
    }
    const living = next.players.filter(player => player.hp > 0);
    const remaining = next.treasure.filter(tile => !has(living, tile));
    next.gold += next.treasure.length - remaining.length;
    next.treasure = remaining;
    next.open ||= state.plates.every(tile => has(living, tile));
    if (next.tick >= limit || !living.length) next.outcome = "lost";
    else if (next.open && living.length === 2 && living.every(player => distance(player, state.exit) <= 1)) {
      if (state.floor === 5) next.outcome = "won";
      else return { ...next, ...chamber(state.seed, state.floor + 1, state.rank) };
    }
    return next;
  },
};
