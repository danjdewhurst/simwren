import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createGame } from "../examples/studio/game.ts";
import { sample } from "../examples/studio/sample.ts";
import { generateLayout, type LayoutPlan } from "../src/layout.ts";
import type { Level, Cell } from "../src/level3d.ts";

export const seeds = [0, 42, 127, 65537, 2147483648, 4294967295];
export const plan: LayoutPlan = {
  seed: 42,
  rooms: 3,
  plots: 2,
  paths: "tree",
  wall: "rock",
  house: "crate",
  landmarks: ["pine", "oak"],
  budget: 2,
};

export function runLayout(seed: number) {
  const start = performance.now();
  const result = generateLayout({ ...plan, seed }, sample.assets);
  const ms = performance.now() - start;
  assert(result.ok);
  return { result, ms };
}

// Derive routes independently of the generator's graph, then walk them in the real game.
export function inspectLayout(level: Level) {
  const game = createGame(level, true);
  let state = game.initial();
  const key = ({ x, z }: Cell) => 21 * z + x;
  const blocked = new Set(level.objects.map(key));
  const commands: Cell[] = [];
  goals: for (const goal of [...level.spawns, ...level.gems]) {
    const player = state.players[0];
    assert(player);
    const queue: Cell[] = [player];
    const previous = new Map<number, Cell>([[key(player), player]]);
    for (const cell of queue) {
      if (key(cell) === key(goal)) break;
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const next = { x: cell.x + dx, z: cell.z + dz };
        if (
          next.x < 1 ||
          next.x > 19 ||
          next.z < 1 ||
          next.z > 15 ||
          blocked.has(key(next)) ||
          previous.has(key(next))
        )
          continue;
        previous.set(key(next), cell);
        queue.push(next);
      }
    }
    const moves: Cell[] = [];
    for (let p = goal; key(p) !== key(player); ) {
      const from = previous.get(key(p));
      assert(from, "No route to " + JSON.stringify(goal));
      moves.push({ x: p.x - from.x, z: p.z - from.z });
      p = from;
    }
    for (const move of moves.reverse()) {
      assert(game.accepts(move));
      for (let tick = 0; tick < 4; tick++) {
        state = game.step(state, [move, null]);
        commands.push(move);
        if (state.won) break goals;
      }
    }
    assert.equal(state.players[0]?.x, goal.x);
    assert.equal(state.players[0]?.z, goal.z);
  }
  assert(state.won);
  return { hash: createHash("sha256").update(JSON.stringify(level)).digest("hex"), commands };
}
