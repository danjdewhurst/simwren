import { anchorCell } from "../../src/level3d-core.ts";
import type { Cell, Placement } from "../../src/level3d.ts";
import { cos, sin } from "../../src/trig.ts";
import { type Box, heightAt, overlaps, type Point, radius, travel, type World } from "../../src/world3d.ts";
import type { Move, State } from "./game.ts";

/** In placement order. Absolute base Y (deck Y for lifts), vertical velocity in m/s. */
export type ObjectState = Point & {
  broken?: true;
  yaw?: number;
  omega?: number;
  vy: number;
  vx?: number;
  vz?: number;
  rollX?: number;
  rollZ?: number;
  active: boolean;
  pressed: boolean;
};
type Footprint = Cell & { width: number; depth: number; round?: number; yaw?: number };
const dt = 0.05;

// A circle is a rectangle of zero extent with rounded corners.
function intersects(a: Footprint, b: Footprint) {
  // Test both sets of face normals for a swinging gate. A ball has no face normals.
  if (a.yaw || b.yaw) {
    if (a.round) return intersects(b, a);
    const dx = b.x - a.x,
      dz = b.z - a.z;
    for (const [first, second] of [
      [a, b],
      [b, a],
    ] as const) {
      const angle = first.yaw ?? 0,
        c = cos(angle),
        s = sin(angle);
      const x = Math.abs(c * dx - s * dz) - first.width / 2;
      const z = Math.abs(s * dx + c * dz) - first.depth / 2;
      if (second.round) {
        const r = second.round;
        const hx = Math.max(0, second.width / 2 - r);
        const hz = Math.max(0, second.depth / 2 - r);
        if (!hx && !hz) return Math.hypot(Math.max(0, x), Math.max(0, z)) < r - 1e-9;
        // A swept ball is a capsule. Check the centre segment, its end caps
        // and the distance from each gate corner to the segment.
        if (intersects(first, { x: second.x, z: second.z, width: 2 * hx, depth: 2 * hz })) return true;
        for (const sign of [-1, 1]) {
          const ex = dx + sign * hx,
            ez = dz + sign * hz;
          if (
            Math.hypot(
              Math.max(0, Math.abs(c * ex - s * ez) - first.width / 2),
              Math.max(0, Math.abs(s * ex + c * ez) - first.depth / 2),
            ) <
            r - 1e-9
          )
            return true;
          for (const side of [-1, 1]) {
            const u = (sign * first.width) / 2,
              v = (side * first.depth) / 2;
            if (
              Math.hypot(
                Math.max(0, Math.abs(c * u + s * v - dx) - hx),
                Math.max(0, Math.abs(c * v - s * u - dz) - hz),
              ) <
              r - 1e-9
            )
              return true;
          }
        }
        return false;
      }
      const relative = angle - (second.yaw ?? 0),
        u = Math.abs(cos(relative)),
        v = Math.abs(sin(relative));
      if (
        x >= (u * second.width + v * second.depth) / 2 - 1e-9 ||
        z >= (v * second.width + u * second.depth) / 2 - 1e-9
      )
        return false;
    }
    return true;
  }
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
    const object = objects[i];
    const { joint, limit = 0, breakImpulse } = object ?? {};
    const anchor = object && joint ? anchorCell(object) : box;
    const mount =
      joint === "suspension" ? world.placements.find(p => p.x === anchor.x && p.z === anchor.z) : undefined;
    const momentum =
      !!joint || (role === "dynamic" && [mass, friction, impulseX, impulseZ].some(v => v !== undefined));
    return {
      box,
      anchor,
      mount,
      joint,
      limit,
      breakImpulse,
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
    type Item = (typeof items)[number];
    const decks = items.filter(p => p.joint === "suspension");
    const solid = (p: Item) => !!p.joint || !p.body.broken;
    const dynamics = items.filter(p => p.role === "dynamic" && p.joint !== "suspension" && solid(p));
    function fracture(item: Item, impulse: number) {
      const { body, breakImpulse } = item;
      if (body.broken || breakImpulse === undefined || impulse < breakImpulse) return;
      body.broken = true;
      delete body.omega;
      next.debris ??= [];
      if (next.debris.length < 8) next.debris.push({ x: body.x, y: body.y, z: body.z, age: 0 });
    }
    const hinged = (p: Item) => p.joint === "hinge" && !p.body.broken;
    const lifts = items.filter(p => p.role === "lift");
    const doors = items.filter(p => p.role === "door");
    const obstacles: Box[] = doors.filter(p => !p.body.active).map(p => ({ ...p.box, top: Infinity }));
    for (const { box, body } of lifts) obstacles.push({ ...box, top: body.y });

    for (const { box, body } of decks) obstacles.push({ ...box, top: body.y });

    function footprint({ box, body, shape }: (typeof items)[number]) {
      const diameter = Math.min(box.width, box.depth);
      const dimensions = shape === "ball" ? { width: diameter, depth: diameter, round: diameter / 2 } : box;
      return { ...dimensions, x: body.x, z: body.z, yaw: body.yaw };
    }
    // Match the conservative axis-aligned clearance used by the route search.
    function hitsNpc(body: Footprint) {
      if (!next.npc) return false;
      const c = Math.abs(cos(body.yaw ?? 0)),
        s = Math.abs(sin(body.yaw ?? 0));
      return intersects(
        {
          x: body.x,
          z: body.z,
          width: c * body.width + s * body.depth,
          depth: s * body.width + c * body.depth,
        },
        feet(next.npc),
      );
    }
    function walk(player: Point, slot: number, dx: number, dz: number) {
      const target = travel(terrain, player, dx, dz, obstacles);
      if (target.x === player.x && target.z === player.z) return player;
      const hits = dynamics.filter(item => solid(item) && intersects(footprint(item), feet(target)));
      // At a stack, push the lowest body in reach.
      const hit = hits.sort((a, b) => a.body.y - b.body.y)[0];
      if (!hit) return target;
      fracture(hit, 5);
      if (!solid(hit)) return player;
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
        hitsNpc(sweep) ||
        terrain.placements.some(box => intersects(sweep, box)) ||
        obstacles.some(box => intersects(sweep, box)) ||
        dynamics.some(d => solid(d) && d !== hit && intersects(sweep, footprint(d))) ||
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
    // A hinge projects linear momentum onto its tangent. The pivot is fixed
    // at the static object's centre. Bound arc travel per collision probe.
    const top = (item: Item) => item.body.y + (item.box.top - item.base);
    const blocks = (item: Item, other: Item, height = top(other)) =>
      other !== item &&
      solid(other) &&
      (!other.momentum || (height > item.body.y + 1e-9 && top(item) > other.body.y + 1e-9));
    // The support step lifts a body to the ground at its new centre. Check any gate above it first.
    const lifted = (item: Item, x = item.body.x, z = item.body.z) =>
      top(item) + (hinged(item) ? 0 : Math.max(0, heightAt(world, x, z) - item.body.y));
    function swing(item: Item) {
      const { body, anchor, box, mass, bounce } = item;
      const dx = box.x - anchor.x,
        dz = box.z - anchor.z;
      const radius = Math.hypot(dx, dz);
      const inertia = radius ** 2 + (box.width ** 2 + box.depth ** 2) / 12;
      let speed =
        (body.omega ?? 0) +
        ((body.z - anchor.z) * (body.vx ?? 0) - (body.x - anchor.x) * (body.vz ?? 0)) / inertia;
      body.vx = body.vz = 0;
      const limit = (item.limit * Math.PI) / 180;
      const start = body.yaw ?? 0;
      const end = Math.max(-limit, Math.min(limit, start + dt * speed));
      // Even the thinnest legal gate must advance by less than half its thickness.
      const stride = Math.min(0.08, box.width / 3, box.depth / 3);
      const steps = Math.ceil(
        (Math.abs(end - start) * (radius + Math.hypot(box.width, box.depth) / 2)) / stride,
      );
      let impact = Math.abs(start + dt * speed) > limit;
      for (let i = 1; i <= steps; i++) {
        const yaw = start + ((end - start) * i) / steps,
          c = cos(yaw),
          s = sin(yaw);
        const x = anchor.x + c * dx + s * dz,
          z = anchor.z + c * dz - s * dx;
        const pose = { ...box, x, z, yaw };
        const w = (Math.abs(c) * box.width + Math.abs(s) * box.depth) / 2;
        const d = (Math.abs(c) * box.depth + Math.abs(s) * box.width) / 2;
        if (
          x < w ||
          x > 20 - w ||
          z < d ||
          z > 16 - d ||
          heightAt(world, x, z) > body.y + 0.32 ||
          hitsNpc(pose) ||
          terrain.placements.some(p => intersects(pose, p)) ||
          obstacles.some(p => intersects(pose, p)) ||
          players.some((p, i) => (!solo || i === 0 || joined[i]) && intersects(pose, feet(p))) ||
          dynamics.some(p => intersects(pose, footprint(p)) && blocks(item, p, lifted(p)))
        ) {
          impact = true;
          break;
        }
        Object.assign(body, { x, z, yaw });
      }
      if (impact) {
        fracture(item, mass * Math.abs(speed) * radius);
        speed *= -bounce;
      }
      if (body.broken) {
        body.vx = speed * (body.z - anchor.z) || 0;
        body.vz = -speed * (body.x - anchor.x) || 0;
      } else body.omega = Math.abs(speed) < 0.001 ? 0 : speed * 0.94;
    }
    function slide(item: Item, axis: "x" | "z", velocity: number) {
      if (!velocity) return 0;
      const { body, bounce } = item;
      const from: Footprint = footprint(item);
      const turned = from.yaw ? { ...from } : undefined;
      // After release, sweep the gate's world-axis bounds at its final yaw.
      if (from.yaw) {
        const c = Math.abs(cos(from.yaw)),
          s = Math.abs(sin(from.yaw));
        [from.width, from.depth] = [c * from.width + s * from.depth, s * from.width + c * from.depth];
        delete from.yaw;
      }
      const extent = axis === "x" ? "width" : "depth";
      /** The bounds of a turned box can cover a neighbour that the box itself does not touch. Move the box there. */
      function meets(bounds: Footprint, other: Footprint, delta: number) {
        if (!intersects(bounds, other)) return false;
        if (!turned || !intersects(from, other)) return true;
        const steps = Math.ceil(Math.abs(delta) / Math.min(0.08, turned.width / 3, turned.depth / 3));
        for (let i = 1; i <= steps; i++)
          if (intersects({ ...turned, [axis]: turned[axis] + (delta * i) / steps }, other)) return true;
        return false;
      }
      function blocked(delta: number) {
        const centre = from[axis] + delta;
        const edge = from[extent] / 2;
        if (centre < edge || centre > (axis === "x" ? 20 : 16) - edge) return true;
        const sweep = { ...from, [axis]: from[axis] + delta / 2, [extent]: from[extent] + Math.abs(delta) };
        if (
          hitsNpc(sweep) ||
          terrain.placements.some(box => meets(sweep, box, delta)) ||
          obstacles.some(box => meets(sweep, box, delta)) ||
          players.some((p, i) => (!solo || i === 0 || joined[i]) && meets(sweep, feet(p), delta)) ||
          dynamics.some(d => blocks(item, d) && meets(sweep, footprint(d), delta))
        )
          return true;
        // Height is linear between grid lines and triangle diagonals (x + z is integral).
        const tooHigh = (distance: number) =>
          heightAt(world, from.x + (axis === "x" ? distance : 0), from.z + (axis === "z" ? distance : 0)) >
          body.y + 0.32 + 1e-9;
        if (tooHigh(delta)) return true;
        const target = { ...from, [axis]: centre };
        const reach = lifted(item, target.x, target.z);
        if (
          dynamics.some(
            d =>
              hinged(d) &&
              reach > d.body.y + 1e-9 &&
              top(d) > body.y + 1e-9 &&
              meets(target, footprint(d), delta),
          )
        )
          return true;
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
        const impulse = item.mass * Math.abs(velocity);
        body[axis] += delta;
        fracture(item, impulse);
        const contact = { ...from, [axis]: from[axis] + delta + Math.sign(velocity) * 0.00001 };
        for (const other of dynamics) {
          if (
            other !== item &&
            solid(other) &&
            top(other) > body.y &&
            top(item) > other.body.y &&
            intersects(contact, footprint(other))
          )
            fracture(other, impulse);
        }
      }
      if (!impact) body[axis] += delta;
      if (from.round) {
        if (axis === "x") body.rollZ = (body.rollZ ?? 0) - delta / from.round;
        else body.rollX = (body.rollX ?? 0) + delta / from.round;
      }
      return impact ? -velocity * bounce || 0 : velocity;
    }
    for (const item of dynamics) {
      if (!solid(item)) continue;
      if (hinged(item)) {
        swing(item);
        continue;
      }
      if (!item.momentum) continue;
      const { body } = item;
      body.vx = slide(item, "x", body.vx ?? 0);
      if (solid(item)) body.vz = slide(item, "z", body.vz ?? 0);
    }
    // Resolve supports bottom first, independent of placement order.
    for (const item of dynamics.sort((a, b) => a.body.y - b.body.y)) {
      if (!solid(item) || hinged(item)) continue;
      const { body, gravity, bounce, friction, momentum } = item;
      let floor = heightAt(world, body.x, body.z);
      if (momentum) {
        for (const lower of dynamics) {
          if (lower === item) break;
          if (solid(lower) && lower.momentum && intersects(footprint(item), footprint(lower)))
            floor = Math.max(floor, top(lower));
        }
      }
      // A gate can swing above a bouncing crate between ground contacts.
      if (momentum && body.vy > 0) {
        const peakTime = Math.min(dt, body.vy / gravity);
        const rise = peakTime * (body.vy - (gravity * peakTime) / 2);
        let clearance = Infinity;
        for (const gate of dynamics) {
          if (!hinged(gate)) continue;
          const gap = gate.body.y - top(item);
          if (gap >= -1e-9 && gap <= rise && intersects(footprint(item), footprint(gate)))
            clearance = Math.min(clearance, Math.max(0, gap));
        }
        if (Number.isFinite(clearance)) {
          const speed = Math.sqrt(Math.max(0, body.vy ** 2 - 2 * gravity * clearance));
          body.y += clearance;
          body.vy = -speed * bounce;
          fracture(item, item.mass * speed);
          continue;
        }
      }
      const distance = body.y - floor;
      const fall = dt * ((gravity * dt) / 2 - body.vy);
      if (distance > fall) {
        body.y -= fall;
        body.vy -= gravity * dt;
      } else {
        // Use the impact speed at the surface, not the end of the tick.
        const speed = Math.sqrt(body.vy ** 2 + 2 * gravity * Math.max(0, distance));
        body.y = floor;
        fracture(item, item.mass * speed);
        const rebound = bounce * speed;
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
            d =>
              solid(d) && d.body.y === heightAt(world, d.body.x, d.body.z) && intersects(footprint(d), box),
          );
      }
      body.pressed = role === "trigger" ? body.active : pressed;
      if (body.active) powered.add(channel);
    }
    dispatch(powered);
    const active = (channel: number) => next.custom?.channels[channel] ?? powered.has(channel);
    for (const { body, box, channel } of doors) {
      body.active =
        active(channel) ||
        occupied(box) ||
        (body.active && !!next.npc && overlaps(next.npc.x, next.npc.z, box)) ||
        dynamics.some(d => solid(d) && intersects(footprint(d), box));
    }
    for (const { body, channel, base, elevation } of lifts) {
      body.active = active(channel);
      const target = base + (body.active ? (elevation ?? 2) : 0);
      body.y += Math.max(-0.1, Math.min(0.1, target - body.y));
    }
    // A guided spring holds an unloaded deck at its authored height.
    // Each rider adds 1 kg. A snapped support leaves a falling, usable deck.
    for (const deck of decks) {
      const { base, body, box, gravity, mass, limit, elevation = 0 } = deck;
      const load = players.filter(
        (p, i) => joined[i] && Math.abs(p.y - body.y) < 1e-9 && overlaps(p.x, p.z, box),
      ).length;
      // The guide takes horizontal force. A flatter cable needs greater tension.
      const rise = (deck.mount?.top ?? body.y + 1) - body.y;
      const span = Math.hypot(deck.anchor.x - box.x, deck.anchor.z - box.z, rise);
      fracture(deck, ((mass + load) * gravity * dt * span) / rise);
      const rest = base + elevation;
      const floor = body.broken ? base : Math.max(base, rest - limit);
      const acceleration = body.broken
        ? -gravity
        : 40 * (rest - body.y) - 10 * body.vy - (load * gravity) / mass;
      body.vy += dt * acceleration;
      body.y = Math.max(floor, Math.min(rest, body.y + body.vy * dt));
      if (body.y === floor || body.y === rest) body.vy = 0;
    }
    // A player can straddle two decks or step onto a crate as a lift descends.
    for (const p of players) {
      const supports = [...lifts, ...decks].filter(({ box }) => overlaps(p.x, p.z, box));
      if (!supports.length) continue;
      p.y = Math.max(heightAt(world, p.x, p.z), ...supports.map(({ body }) => body.y));
      for (const box of terrain.placements) if (overlaps(p.x, p.z, box)) p.y = Math.max(p.y, box.top);
    }
    return items.every(item => item.role !== "objective" || item.body.active);
  }
  return { initial, advance, tickMs: dt * 1000 };
}
