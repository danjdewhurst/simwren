import { decide, initialDecision, occludes } from "./behaviour.ts";
import type { Cell, Level, Placement } from "../../src/level3d.ts";
import { heightAt, overlaps, radius, travel, type World } from "../../src/world3d.ts";
import type { State } from "./game.ts";

type NPC = NonNullable<Level["npc"]>;
export type Segment = { from: Cell; to: Cell; path: Cell[] };
// Quarter-metre coordinates in a 128-column grid.
const key = (p: Cell) => 4 * (p.z * 128 + p.x);
const same = (a: Cell, b: Cell) => a.x === b.x && a.z === b.z;

export function navigation(world: World, objects: Placement[], input: NPC) {
  const npc = structuredClone(input);
  const specs = world.placements.map((box, i) => ({
    box,
    role: objects[i]?.role,
    joint: objects[i]?.joint,
    i,
  }));
  // Keep NPCs on terrain. Static props block even when a player could step onto them.
  const ground = {
    ...world,
    placements: specs.filter(p => !p.role || p.role === "lift").map(({ box }) => ({ ...box, top: Infinity })),
  };
  const movable = specs.filter(p => p.role === "door" || p.role === "dynamic");
  const point = ({ x, z }: Cell) => ({ x, z, y: heightAt(world, x, z) });
  const initial = () => ({
    ...point(npc),
    waypoint: 0,
    ...(npc.behaviour === "tree" && npc.tree ? { decision: initialDecision(npc.tree) } : {}),
  });
  // Cache only immutable terrain edges. Never reuse a door or body position across snapshots.
  const edges = new Map<number, boolean>();
  function movingBoxes(state?: State) {
    return movable.flatMap(({ box, role, i, joint }) => {
      const body = state?.objects[i];
      if (role === "door" ? body?.active : body?.broken && !joint) return [];
      const yaw = body?.yaw ?? 0,
        c = Math.abs(Math.cos(yaw)),
        s = Math.abs(Math.sin(yaw));
      return [
        {
          x: body?.x ?? box.x,
          z: body?.z ?? box.z,
          width: c * box.width + s * box.depth,
          depth: s * box.width + c * box.depth,
        },
      ];
    });
  }
  function search(state?: State) {
    const obstacles = movingBoxes(state);
    function clear(a: Cell, b: Cell) {
      const id = key(a) * 8192 + key(b);
      let allowed = edges.get(id);
      if (allowed === undefined) {
        allowed = same(travel(ground, point(a), b.x - a.x, b.z - a.z), b);
        edges.set(id, allowed);
      }
      return (
        allowed &&
        !obstacles.some(
          o =>
            Math.abs(o.x - (a.x + b.x) / 2) < (o.width + Math.abs(a.x - b.x)) / 2 + radius - 1e-9 &&
            Math.abs(o.z - (a.z + b.z) / 2) < (o.depth + Math.abs(a.z - b.z)) / 2 + radius - 1e-9,
        )
      );
    }
    return function route(from: Cell, to: Cell): Cell[] {
      // An editor waypoint can be invalid even when the next step is clear.
      for (const { x, z } of [from, to]) {
        if (!Number.isInteger(x) || !Number.isInteger(z)) continue;
        const y = heightAt(world, x, z);
        if (
          Math.hypot(heightAt(world, x + 1, z) - y, heightAt(world, x, z + 1) - y) > world.maxSlope ||
          ground.placements.some(box => overlaps(x, z, box)) ||
          !clear({ x, z }, { x, z })
        )
          return [];
      }
      // At most 285 integer cells plus the current point between two neighbours.
      const queue = [from],
        parent = new Map<number, Cell>();
      for (const p of queue) {
        if (same(p, to)) {
          const path = [p];
          let cursor = p;
          while (!same(cursor, from)) {
            const previous = parent.get(key(cursor));
            if (!previous) throw new Error("Missing NPC route predecessor");
            path.push(previous);
            cursor = previous;
          }
          return path.reverse();
        }
        const { x, z } = p;
        const neighbours = !Number.isInteger(x)
          ? [
              { x: Math.floor(x), z },
              { x: Math.ceil(x), z },
            ]
          : !Number.isInteger(z)
            ? [
                { x, z: Math.floor(z) },
                { x, z: Math.ceil(z) },
              ]
            : [
                { x: x + 1, z },
                { x: x - 1, z },
                { x, z: z + 1 },
                { x, z: z - 1 },
              ];
        for (const q of neighbours) {
          if (
            q.x < 1 ||
            q.x > 19 ||
            q.z < 1 ||
            q.z > 15 ||
            same(q, from) ||
            parent.has(key(q)) ||
            !clear(p, q)
          )
            continue;
          parent.set(key(q), p);
          queue.push(q);
        }
      }
      return [];
    };
  }
  const stops = [...npc.waypoints, npc];
  function preview(): Segment[] {
    const route = search();
    let from: Cell = npc;
    return stops.map(to => {
      const segment = { from, to, path: route(from, to) };
      from = to;
      return segment;
    });
  }
  function destination(player: Cell) {
    return {
      x: Math.max(1, Math.min(19, Math.round(player.x))),
      z: Math.max(1, Math.min(15, Math.round(player.z))),
    };
  }
  function advance(state: State, previous: Cell[] = state.players) {
    const p = state.npc;
    if (!p || npc.behaviour === "idle") return;
    let target: Cell | undefined;
    let patrol = npc.behaviour === "patrol";
    if (npc.behaviour === "tree") {
      if (!npc.tree) return;
      const boxes = [...ground.placements, ...movingBoxes(state)];
      const decision = decide(npc.tree, p, state, previous, q => !boxes.some(box => occludes(p, q, box)));
      if (decision.action === "wait") return;
      patrol = decision.action === "patrol";
      if (!patrol && decision.target !== null) {
        const contact = decision.memory[decision.target];
        if (contact) target = destination(contact);
      }
    }
    if (patrol) {
      for (let i = 0; i < stops.length; i++) {
        target = stops[p.waypoint];
        if (!target || !same(p, target)) break;
        p.waypoint = (p.waypoint + 1) % stops.length;
      }
    } else if (npc.behaviour === "chase") {
      let distance = Infinity;
      state.players.forEach((player, i) => {
        const d = Math.hypot(player.x - p.x, player.z - p.z);
        if (state.joined[i] && d < distance) {
          distance = d;
          target = destination(player);
        }
      });
    }
    if (!target || same(p, target)) return;
    const next = search(state)(p, target)[1];
    if (next)
      Object.assign(
        p,
        point({ x: p.x + Math.sign(next.x - p.x) * 0.25, z: p.z + Math.sign(next.z - p.z) * 0.25 }),
      );
  }
  return { initial, preview, advance };
}
