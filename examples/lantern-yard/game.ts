import { goalOf, restTicks, roundTicks, safeTicks, startTicks, tickMs } from "./timing.ts";
import RAPIER from "@dimforge/rapier3d-deterministic-compat";
import type { PrivateGame } from "../../src/game.ts";
import { aim, gravity, hands } from "./aim.ts";

await RAPIER.init();

// Zero means idle. Each positive action number can fire once per slot, even after a delayed ack.
export type Move = { x: number; z: number; jump: number; throw: number };
export type Pose = { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number };
/** `safe` counts the ticks in which no ball can hit this courier again. */
export type Player = Pose & { dx: number; dz: number; safe: number };
/** `live` is the slot of the thrower until the first contact, then null. */
export type Ball = Pose & { live: number | null };
export type Match = {
  round: number;
  /** One courier plays against the clock and aims at lanterns. */
  solo: boolean;
  /** Ticks until the start. They count down when a courier is present. */
  startIn: number;
  /** Ticks left on the clock. At 0 with a level score, the next hit wins. */
  clock: number;
  scores: number[];
  winner: number | null;
  /** Ticks until the next round, or 0 during play. */
  restIn: number;
  /** The crates that carry a lantern in solo play. */
  lit: number[];
};
type Yard = Match & { tick: number; players: Player[]; crates: Pose[]; balls: Ball[] };
/** `press` is the highest action number that the room handled for the player's own slot. */
export type View = Yard & { press: number };
type Pilot = {
  handle: number;
  dx: number;
  dz: number;
  ready: number;
  jump: number;
  toss: number;
  safe: number;
  /** The rules cannot see a connection, so a courier is present after its first command. */
  here: boolean;
};
type Shot = { handle: number; by: number; live: boolean };
type Bodies = { pilots: Pilot[]; cubes: number[]; shots: Shot[] };
export type State = Bodies & { snapshot: string; view: Yard };

const { World, ColliderDesc, RigidBodyDesc, Ball } = RAPIER;

// Preserve solver contacts and velocities in the trace. Only transforms go over the wire.
function save(world: RAPIER.World, tick: number, bodies: Bodies, match: Match): State {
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
      ...match,
      tick,
      players: bodies.pilots.map(({ handle, dx, dz, safe }) => ({ ...pose(handle), dx, dz, safe })),
      crates: bodies.cubes.map(pose),
      balls: [...bodies.shots]
        .sort((a, b) => a.handle - b.handle)
        .map(({ handle, by, live }) => ({ ...pose(handle), live: live ? by : null })),
    },
  };
}

/** Build a new yard. The tick, the press numbers and the presence of each courier continue. */
function launch(round: number, tick = 0, before: readonly Pilot[] = []): State {
  const world = new World({ x: 0, y: -gravity, z: 0 });
  try {
    world.timestep = tickMs / 1000;
    world.createCollider(ColliderDesc.cuboid(10, 0.5, 7).setTranslation(0, -0.5, 0));
    // Two bodies that push each other apart can throw a ball far up. An unseen roof keeps it in the yard.
    world.createCollider(ColliderDesc.cuboid(10, 0.5, 7).setTranslation(0, 8.5, 0));
    for (const side of [-1, 1]) {
      world.createCollider(ColliderDesc.cuboid(0.5, 10, 7).setTranslation(side * 9.5, 10, 0));
      world.createCollider(ColliderDesc.cuboid(10, 10, 0.5).setTranslation(0, 10, side * 6.5));
    }
    const pilots = [0, 1].map((slot): Pilot => {
      // The couriers change sides each round. Two crates stand between them at the start.
      const side = (slot + round) % 2 ? -1 : 1;
      const body = world.createRigidBody(
        RigidBodyDesc.dynamic()
          .setTranslation(side * 8, 0.75, -1)
          .lockRotations(),
      );
      world.createCollider(ColliderDesc.capsule(0.3, 0.45).setDensity(4).setFriction(0), body);
      const { jump = 0, toss = 0, here = false } = before[slot] ?? {};
      return { handle: body.handle, dx: -side, dz: 0, ready: 0, jump, toss, safe: 0, here };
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
    const match: Match = {
      round,
      solo: !pilots.every(pilot => pilot.here),
      startIn: startTicks,
      clock: roundTicks,
      scores: [0, 0],
      winner: null,
      restIn: 0,
      // One lantern for each pair of crates. The other side of the yard has the mirror image.
      lit: round % 2 ? [0, 3, 4] : [1, 2, 5],
    };
    return save(world, tick, { pilots, cubes, shots: [] }, match);
  } finally {
    world.free();
  }
}

/**
 * True if a courier stands on something. A courier can rest on the side of a ball, away from its middle, so move a
 * foot down and not a thin ray. The foot is narrower than the body, so a wall or a crate beside it gives no support.
 */
function supported(world: RAPIER.World, body: RAPIER.RigidBody) {
  const { x, y, z } = body.translation();
  const foot = new Ball(0.4);
  const down = { x: 0, y: -1, z: 0 };
  const turn = { x: 0, y: 0, z: 0, w: 1 };
  // The foot starts 0.05 above the bottom of the body and reaches 0.04 below it.
  const from = { x, y: y - 0.3, z };
  return !!world.castShape(from, turn, down, foot, 0, 0.09, true, undefined, undefined, undefined, body);
}

/** Throw a new ball, or the oldest one after eight throws. */
function toss(world: RAPIER.World, shots: Shot[], by: number, from: Player, targets: (Pose | undefined)[]) {
  const oldest = shots.length === 8 ? shots.shift() : undefined;
  const ball = oldest
    ? world.getRigidBody(oldest.handle)
    : world.createRigidBody(RigidBodyDesc.dynamic().setCcdEnabled(true));
  if (!oldest) {
    world.createCollider(
      ColliderDesc.ball(0.32)
        .setDensity(4)
        .setRestitution(0.8)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max),
      ball,
    );
  }
  const { x, y, z } = aim(from, targets);
  ball.setTranslation({ x: from.x, y: from.y + hands, z: from.z }, true);
  ball.setLinvel({ x, y, z }, true);
  ball.setAngvel({ x: 0, y: 0, z: 0 }, true);
  shots.push({ handle: ball.handle, by, live: true });
}

/**
 * The colliders that a ball touches. Compare colliders, not bodies: in a restored world, `parent()` of the floor can
 * return the first courier.
 */
function touched(world: RAPIER.World, handle: number) {
  const ball = world.getRigidBody(handle).collider(0);
  const colliders = new Set<number>();
  world.contactPairsWith(ball, other => {
    // A pair can exist before the two shapes meet.
    let contact = false;
    world.contactPair(ball, other, manifold => {
      contact ||= manifold.numSolverContacts() > 0;
    });
    if (contact) colliders.add(other.handle);
  });
  return colliders;
}

/** End each throw at its first contact and count the hits. All throws of a tick count together. */
function score(world: RAPIER.World, match: Match, { pilots, cubes, shots }: Bodies) {
  const scores = [...match.scores];
  const hit = new Set<number>();
  let lit = match.lit;
  const collider = (body = -1) => world.getRigidBody(body)?.collider(0).handle ?? -1;
  for (const shot of shots) {
    if (!shot.live) continue;
    const touching = touched(world, shot.handle);
    touching.delete(collider(pilots[shot.by]?.handle));
    if (!touching.size) continue;
    shot.live = false;
    if (match.restIn) continue;
    if (match.solo) {
      const crate = lit.find(i => touching.has(collider(cubes[i])));
      if (crate === undefined) continue;
      // The lantern moves to the crate that started on the other side of the yard.
      lit = lit.map(i => (i === crate ? i ^ 1 : i));
    } else {
      const rival = pilots[1 - shot.by];
      if (!rival || rival.safe || !touching.has(collider(rival.handle))) continue;
      hit.add(1 - shot.by);
    }
    scores[shot.by] = (scores[shot.by] ?? 0) + 1;
  }
  for (const slot of hit) {
    const pilot = pilots[slot];
    if (pilot) pilot.safe = safeTicks;
  }
  return { scores, lit };
}

function axis(value: unknown) {
  return value === -1 || value === 0 || value === 1;
}

export const game: PrivateGame<State, Move, View> = {
  tickMs,
  slots: 2,
  initial: () => launch(1),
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
    const { view } = state;
    const tick = view.tick + 1;
    const here = state.pilots.map((pilot, slot) => pilot.here || !!inputs[slot]);
    const pilots = state.pilots.map((pilot, slot) => ({ ...pilot, here: here[slot] ?? false }));
    // A second courier ends the solo round, and the duel starts from the beginning.
    const joined = view.solo && !view.startIn && here.every(Boolean);
    // Every tick handles its press numbers, or a repeated command could act in the next round.
    const handled = ({ jump, toss }: Pilot, slot: number) => ({
      jump: Math.max(jump, inputs[slot]?.jump ?? 0),
      toss: Math.max(toss, inputs[slot]?.throw ?? 0),
    });
    if (joined || view.restIn === 1) {
      const next = pilots.map((pilot, slot) => ({ ...pilot, ...handled(pilot, slot) }));
      return launch(view.round + 1, tick, next);
    }

    const solo = view.startIn ? !here.every(Boolean) : view.solo;
    const match: Match = {
      round: view.round,
      solo,
      startIn: here.some(Boolean) ? Math.max(0, view.startIn - 1) : view.startIn,
      clock: view.startIn || view.restIn ? view.clock : Math.max(0, view.clock - 1),
      scores: view.scores,
      winner: view.winner,
      restIn: Math.max(0, view.restIn - 1),
      lit: view.lit,
    };
    const world = World.restoreSnapshot(Buffer.from(state.snapshot, "base64"));
    try {
      // The place of an absent courier is empty in solo play.
      if (view.startIn && !match.startIn)
        for (const pilot of pilots) if (!pilot.here) world.getRigidBody(pilot.handle).setEnabled(false);
      const shots = state.shots.map(shot => ({ ...shot }));
      pilots.forEach((pilot, slot) => {
        const body = world.getRigidBody(pilot.handle);
        const input = inputs[slot];
        // Before the start a command changes nothing, but its press numbers count as handled.
        const move = view.startIn ? null : input;
        const length = Math.hypot(move?.x ?? 0, move?.z ?? 0);
        if (move && length) {
          pilot.dx = (move.x + 0) / length;
          pilot.dz = (move.z + 0) / length;
        }
        const from = view.players[slot];
        let y = body.linvel().y;
        if (move && move.jump > pilot.jump && y <= 0.1) {
          const origin = body.translation();
          if (origin.y <= 0.76 || supported(world, body)) y = 8;
        }
        body.setLinvel({ x: length ? pilot.dx * 5 : 0, y, z: length ? pilot.dz * 5 : 0 }, true);
        if (from && move && move.throw > pilot.toss && tick >= pilot.ready) {
          const targets = solo ? view.lit.map(i => view.crates[i]) : [view.players[1 - slot]];
          toss(world, shots, slot, { ...from, dx: pilot.dx, dz: pilot.dz }, targets);
          pilot.ready = tick + 10;
        }
        Object.assign(pilot, handled(pilot, slot));
        pilot.safe = Math.max(0, pilot.safe - 1);
      });
      world.step();
      const bodies = { pilots, cubes: state.cubes, shots };
      Object.assign(match, score(world, match, bodies));
      if (!match.startIn && !view.restIn) {
        const [a = 0, b = 0] = match.scores;
        const reached = Math.max(a, b) >= goalOf(match);
        const finished = reached || !match.clock;
        // A level duel goes on until the next hit. A solo round ends with the clock.
        if (finished && (a !== b || solo)) {
          match.winner = reached || !solo ? Number(b > a) : null;
          match.restIn = restTicks;
        }
      }
      return save(world, tick, bodies, match);
    } finally {
      world.free();
    }
  },
};
