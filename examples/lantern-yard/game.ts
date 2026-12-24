import { tickMs } from "./timing.ts";
import RAPIER from "@dimforge/rapier3d-deterministic-compat";
import type { PrivateGame } from "../../src/game.ts";

await RAPIER.init();

// Zero means idle. Each positive action number can fire once per slot, even after a delayed ack.
export type Move = { x: number; z: number; jump: number; throw: number };
export type Pose = { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number };
export type Player = Pose & { dx: number; dz: number };
type Yard = { tick: number; players: Player[]; crates: Pose[]; balls: Pose[] };
/** `press` is the highest action number that the room handled for the player's own slot. */
export type View = Yard & { press: number };
type Pilot = { handle: number; dx: number; dz: number; ready: number; jump: number; toss: number };
type Bodies = { pilots: Pilot[]; cubes: number[]; shots: number[] };
export type State = Bodies & { snapshot: string; view: Yard };

const { World, ColliderDesc, RigidBodyDesc, Ray } = RAPIER;

// Preserve solver contacts and velocities in the trace. Only transforms go over the wire.
function save(world: RAPIER.World, tick: number, bodies: Bodies): State {
  function pose(handle: number): Pose {
    const body = world.getRigidBody(handle);
    const { x, y, z } = body.translation();
    const q = body.rotation();
    // Trace JSON has no signed zero.
    return { x: x + 0, y: y + 0, z: z + 0, qx: q.x + 0, qy: q.y + 0, qz: q.z + 0, qw: q.w + 0 };
  }
  return {
    ...bodies,
    snapshot: Buffer.from(world.takeSnapshot()).toString("base64"),
    view: {
      tick,
      players: bodies.pilots.map(({ handle, dx, dz }) => ({ ...pose(handle), dx, dz })),
      crates: bodies.cubes.map(pose),
      balls: [...bodies.shots].sort((a, b) => a - b).map(pose),
    },
  };
}

function initial(): State {
  const world = new World({ x: 0, y: -20, z: 0 });
  try {
    world.timestep = tickMs / 1000;
    world.createCollider(ColliderDesc.cuboid(10, 0.5, 7).setTranslation(0, -0.5, 0));
    for (const side of [-1, 1]) {
      world.createCollider(ColliderDesc.cuboid(0.5, 10, 7).setTranslation(side * 9.5, 10, 0));
      world.createCollider(ColliderDesc.cuboid(10, 10, 0.5).setTranslation(0, 10, side * 6.5));
    }
    const pilots = [-2, 2].map(x => {
      const body = world.createRigidBody(RigidBodyDesc.dynamic().setTranslation(x, 0.75, 2).lockRotations());
      world.createCollider(ColliderDesc.capsule(0.3, 0.45).setDensity(4).setFriction(0), body);
      return { handle: body.handle, dx: 0, dz: 1, ready: 0, jump: 0, toss: 0 };
    });
    const cubes = (
      [
        [-2, -1],
        [2, -1],
        [-6, -3],
        [6, -3],
        [-6, 2],
        [6, 2],
      ] as const
    ).map(([x, z]) => {
      const body = world.createRigidBody(RigidBodyDesc.dynamic().setTranslation(x, 0.6, z));
      world.createCollider(ColliderDesc.cuboid(0.6, 0.6, 0.6), body);
      return body.handle;
    });
    return save(world, 0, { pilots, cubes, shots: [] });
  } finally {
    world.free();
  }
}

function launch(world: RAPIER.World, shots: number[], player: RAPIER.RigidBody, dx: number, dz: number) {
  const oldest = shots.length === 8 ? shots.shift() : undefined;
  const ball =
    oldest === undefined
      ? world.createRigidBody(RigidBodyDesc.dynamic().setCcdEnabled(true))
      : world.getRigidBody(oldest);
  if (oldest === undefined) {
    world.createCollider(
      ColliderDesc.ball(0.32)
        .setDensity(4)
        .setRestitution(0.8)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max),
      ball,
    );
  }
  const { x, y, z } = player.translation();
  ball.setTranslation({ x, y: y + 1.12, z }, true);
  ball.setLinvel({ x: dx * 12, y: 3, z: dz * 12 }, true);
  ball.setAngvel({ x: 0, y: 0, z: 0 }, true);
  shots.push(ball.handle);
}

function axis(value: unknown) {
  return value === -1 || value === 0 || value === 1;
}

export const game: PrivateGame<State, Move, View> = {
  tickMs,
  slots: 2,
  initial,
  view({ view, pilots }, slot) {
    const pilot = pilots[slot];
    return { ...view, press: Math.max(pilot?.jump ?? 0, pilot?.toss ?? 0) };
  },
  accepts(value): value is Move {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const { x, z, jump, throw: toss } = value as Move;
    return (
      axis(x) &&
      axis(z) &&
      Number.isSafeInteger(jump) &&
      jump >= 0 &&
      Number.isSafeInteger(toss) &&
      toss >= 0 &&
      Object.keys(value).length === 4
    );
  },
  normalizeInput: move => ({
    ...move,
    x: move.x + 0,
    z: move.z + 0,
    jump: move.jump + 0,
    throw: move.throw + 0,
  }),
  step(state, inputs) {
    const world = World.restoreSnapshot(Buffer.from(state.snapshot, "base64"));
    try {
      const tick = state.view.tick + 1;
      const shots = [...state.shots];
      const pilots = state.pilots.map((pilot, slot) => {
        const body = world.getRigidBody(pilot.handle);
        const move = inputs[slot];
        const length = Math.hypot(move?.x ?? 0, move?.z ?? 0);
        const dx = move && length ? (move.x + 0) / length : pilot.dx;
        const dz = move && length ? (move.z + 0) / length : pilot.dz;
        let y = body.linvel().y;
        if (move && move.jump > pilot.jump && y <= 0.1) {
          const origin = body.translation();
          const down = new Ray(origin, { x: 0, y: -1, z: 0 });
          if (origin.y <= 0.76 || world.castRay(down, 0.79, true, undefined, undefined, undefined, body))
            y = 8;
        }
        body.setLinvel({ x: length ? dx * 5 : 0, y, z: length ? dz * 5 : 0 }, true);
        let ready = pilot.ready;
        if (move && move.throw > pilot.toss && tick >= ready) {
          launch(world, shots, body, dx, dz);
          ready = tick + 10;
        }
        return {
          handle: pilot.handle,
          dx,
          dz,
          ready,
          jump: Math.max(pilot.jump, move?.jump ?? 0),
          toss: Math.max(pilot.toss, move?.throw ?? 0),
        };
      });
      world.step();
      return save(world, tick, { pilots, cubes: state.cubes, shots });
    } finally {
      world.free();
    }
  },
};
