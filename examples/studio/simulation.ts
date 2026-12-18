import type { Cell, Placement } from "../../src/level3d.ts";
import { type Box, heightAt, overlaps, type Point, radius, travel, type World } from "../../src/world3d.ts";
import type { Move, State } from "./game.ts";

/** In placement order. Absolute base Y (deck Y for lifts), vertical velocity in m/s. */
export type ObjectState = Point & {
  vy: number;
  vx?: number;
  vz?: number;
  rollX?: number;
  rollZ?: number;
  active: boolean;
  pressed: boolean;
};
type Footprint = Cell & { width: number; depth: number; round?: number };
const dt = 0.05;

// A circle is a rectangle of zero extent with rounded corners.
function intersects(a: Footprint, b: Footprint) {
  const r = (a.round ?? 0) + (b.round ?? 0);
  const dx = Math.abs(a.x - b.x) - (a.width + b.width) / 2 + r;
  const dz = Math.abs(a.z - b.z) - (a.depth + b.depth) / 2 + r;
  return r ? Math.hypot(Math.max(0, dx), Math.max(0, dz)) < r - 1e-9 : Math.max(dx, dz) < -1e-9;
}

function feet(p: Point) {
  return { ...p, width: 2 * radius, depth: 2 * radius };
}

export function simulation(world: World, objects: Placement[], solo: boolean) {
  const specs = world.placements.map((box, i) => {
    const { role, channel = 1, shape, bounce = 0, gravity = 10, elevation } = objects[i] ?? {};
    const base = heightAt(world, box.x, box.z);
    const { mass, friction, impulseX, impulseZ } = objects[i] ?? {};
    const momentum = role === "dynamic" && [mass, friction, impulseX, impulseZ].some(v => v !== undefined);
    return {
      box,
      base,
      momentum,
      mass: mass ?? 1,
      friction: friction ?? 0.4,
      impulseX: impulseX ?? 0,
      impulseZ: impulseZ ?? 0,
      role,
      channel,
      shape,
      bounce,
      gravity,
      elevation,
    };
  });
  const terrain = { ...world, placements: world.placements.filter((_, i) => !specs[i]?.role) };

  function initial(): ObjectState[] {
    return specs.map(({ box, base, role, elevation, momentum, mass, impulseX, impulseZ }) => ({
      ...(momentum ? { vx: impulseX / mass || 0, vz: impulseZ / mass || 0 } : {}),
      x: box.x,
      z: box.z,
      y: base + (role === "dynamic" ? (elevation ?? 0) : 0),
      vy: 0,
      active: false,
      pressed: false,
    }));
  }

  // Mutate only the new tick's detached snapshot. Resolve pushes in slot order.
  function advance(next: State, inputs: readonly (Move | null)[], dispatch: (powered: Set<number>) => void) {
    const { players, joined } = next;
    const items = next.objects.map((body, i) => {
      const spec = specs[i];
      if (!spec) throw new RangeError("Unexpected studio object");
      return { ...spec, body };
    });
    const dynamics = items.filter(p => p.role === "dynamic");
    const lifts = items.filter(p => p.role === "lift");
    const doors = items.filter(p => p.role === "door");
    const obstacles: Box[] = doors.filter(p => !p.body.active).map(p => ({ ...p.box, top: Infinity }));
    for (const { box, body } of lifts) obstacles.push({ ...box, top: body.y });

    function footprint({ box, body, shape }: (typeof items)[number]) {
      const diameter = Math.min(box.width, box.depth);
      const dimensions = shape === "ball" ? { width: diameter, depth: diameter, round: diameter / 2 } : box;
      return { ...dimensions, x: body.x, z: body.z };
    }
    function walk(player: Point, slot: number, dx: number, dz: number) {
      const target = travel(terrain, player, dx, dz, obstacles);
      if (target.x === player.x && target.z === player.z) return player;
      const hits = dynamics.filter(item => intersects(footprint(item), feet(target)));
      // At a stack, push the lowest body in reach.
      const hit = hits.sort((a, b) => a.body.y - b.body.y)[0];
      if (!hit) return target;
      if (hit.momentum) {
        // Players are kinematic. A push adds momentum but never steps inside the body.
        const kick = 5 / hit.mass;
        function push(speed: number, direction: number) {
          const sign = Math.sign(direction);
          return speed + sign * Math.min(kick, Math.max(0, 5 - speed * sign)) || 0;
        }
        if (dx) hit.body.vx = push(hit.body.vx ?? 0, dx);
        if (dz) hit.body.vz = push(hit.body.vz ?? 0, dz);
        return player;
      }
      if (hits.length > 1) return player;
      const from = footprint(hit);
      const to = { ...from, x: from.x + dx, z: from.z + dz };
      const { width, depth } = to;
      if (to.x < width / 2 || to.x > 20 - width / 2 || to.z < depth / 2 || to.z > 16 - depth / 2)
        return player;
      // Sweep the full push so narrow colliders cannot tunnel through walls.
      const sweep = {
        ...to,
        x: from.x + dx / 2,
        z: from.z + dz / 2,
        width: width + Math.abs(dx),
        depth: depth + Math.abs(dz),
      };
      if (
        terrain.placements.some(box => intersects(sweep, box)) ||
        obstacles.some(box => intersects(sweep, box)) ||
        dynamics.some(d => d !== hit && intersects(sweep, footprint(d))) ||
        players.some((p, i) => i !== slot && (!solo || joined[i]) && intersects(sweep, feet(p))) ||
        heightAt(world, to.x, to.z) > hit.body.y + 0.32
      )
        return player;
      hit.body.x = to.x;
      hit.body.z = to.z;
      return target;
    }
    for (const [slot, player] of players.entries()) {
      const move = inputs[slot];
      if (!move) continue;
      const scale = move.x && move.z ? 0.25 * Math.SQRT1_2 : 0.25;
      const alongX = move.x ? walk(player, slot, scale * move.x, 0) : player;
      players[slot] = move.z ? walk(alongX, slot, 0, scale * move.z) : alongX;
    }
    type Item = (typeof dynamics)[number];
    const top = (item: Item) => item.body.y + (item.box.top - item.base);
    function slide(item: Item, axis: "x" | "z", velocity: number) {
      if (!velocity) return 0;
      const { body, bounce } = item;
      const from: Footprint = footprint(item);
      const extent = axis === "x" ? "width" : "depth";
      function blocked(delta: number) {
        const centre = from[axis] + delta;
        const edge = from[extent] / 2;
        if (centre < edge || centre > (axis === "x" ? 20 : 16) - edge) return true;
        const sweep = { ...from, [axis]: from[axis] + delta / 2, [extent]: from[extent] + Math.abs(delta) };
        if (
          terrain.placements.some(box => intersects(sweep, box)) ||
          obstacles.some(box => intersects(sweep, box)) ||
          players.some((p, i) => (!solo || i === 0 || joined[i]) && intersects(sweep, feet(p))) ||
          dynamics.some(
            d =>
              d !== item &&
              (!d.momentum || (top(d) > body.y + 1e-9 && top(item) > d.body.y + 1e-9)) &&
              intersects(sweep, footprint(d)),
          )
        )
          return true;
        // Height is linear between grid lines and triangle diagonals (x + z is integral).
        const tooHigh = (distance: number) =>
          heightAt(world, from.x + (axis === "x" ? distance : 0), from.z + (axis === "z" ? distance : 0)) >
          body.y + 0.32 + 1e-9;
        if (tooHigh(delta)) return true;
        for (const start of [from[axis], from.x + from.z]) {
          const stop = start + delta;
          for (let seam = Math.floor(Math.min(start, stop)) + 1; seam < Math.max(start, stop); seam++) {
            if (tooHigh(seam - start)) return true;
          }
        }
        return false;
      }
      let delta = velocity * dt;
      const impact = blocked(delta);
      if (impact) {
        let safe = 0;
        for (let i = 0; i < 20; i++) {
          const mid = (safe + delta) / 2;
          if (blocked(mid)) delta = mid;
          else safe = mid;
        }
        delta = safe;
      }
      body[axis] += delta;
      if (from.round) {
        if (axis === "x") body.rollZ = (body.rollZ ?? 0) - delta / from.round;
        else body.rollX = (body.rollX ?? 0) + delta / from.round;
      }
      return impact ? -velocity * bounce || 0 : velocity;
    }
    for (const item of dynamics) {
      if (!item.momentum) continue;
      const { body } = item;
      body.vx = slide(item, "x", body.vx ?? 0);
      body.vz = slide(item, "z", body.vz ?? 0);
    }
    // Resolve supports bottom first, independent of placement order.
    for (const item of dynamics.sort((a, b) => a.body.y - b.body.y)) {
      const { body, gravity, bounce, friction, momentum } = item;
      let floor = heightAt(world, body.x, body.z);
      if (momentum) {
        for (const lower of dynamics) {
          if (lower === item) break;
          if (lower.momentum && intersects(footprint(item), footprint(lower)))
            floor = Math.max(floor, top(lower));
        }
      }
      const distance = body.y - floor;
      const fall = dt * ((gravity * dt) / 2 - body.vy);
      if (distance > fall) {
        body.y -= fall;
        body.vy -= gravity * dt;
      } else {
        // Use the impact speed at the surface, not the end of the tick.
        const rebound = bounce * Math.sqrt(body.vy ** 2 + 2 * gravity * Math.max(0, distance));
        body.y = floor;
        if (momentum) {
          const vx = body.vx ?? 0,
            vz = body.vz ?? 0;
          const speed = Math.hypot(vx, vz);
          const factor = speed ? Math.max(0, 1 - (friction * gravity * dt) / speed) : 0;
          body.vx = vx * factor || 0;
          body.vz = vz * factor || 0;
        }
        body.vy = rebound > gravity * dt ? rebound : 0;
      }
    }
    const occupied = (box: Box) => players.some((p, i) => joined[i] && overlaps(p.x, p.z, box));
    const powered = new Set<number>();
    for (const { role, body, box, channel } of items) {
      if (role !== "switch" && role !== "trigger" && role !== "objective") continue;
      const pressed = occupied(box);
      if (role === "objective") {
        body.active ||= pressed;
        continue;
      }
      if (role === "switch") {
        if (pressed && !body.pressed) body.active = !body.active;
      } else {
        body.active =
          pressed ||
          dynamics.some(
            d => d.body.y === heightAt(world, d.body.x, d.body.z) && intersects(footprint(d), box),
          );
      }
      body.pressed = role === "trigger" ? body.active : pressed;
      if (body.active) powered.add(channel);
    }
    dispatch(powered);
    const active = (channel: number) => next.custom?.channels[channel] ?? powered.has(channel);
    for (const { body, box, channel } of doors) {
      body.active = active(channel) || occupied(box) || dynamics.some(d => intersects(footprint(d), box));
    }
    for (const { body, channel, base, elevation } of lifts) {
      body.active = active(channel);
      const target = base + (body.active ? (elevation ?? 2) : 0);
      body.y += Math.max(-0.1, Math.min(0.1, target - body.y));
    }
    // A player can straddle two decks or step onto a crate as a lift descends.
    for (const p of players) {
      const decks = lifts.filter(({ box }) => overlaps(p.x, p.z, box));
      if (!decks.length) continue;
      p.y = Math.max(heightAt(world, p.x, p.z), ...decks.map(({ body }) => body.y));
      for (const box of terrain.placements) if (overlaps(p.x, p.z, box)) p.y = Math.max(p.y, box.top);
    }
    return items.every(item => item.role !== "objective" || item.body.active);
  }
  return { initial, advance, tickMs: dt * 1000 };
}
