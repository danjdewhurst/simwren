import RAPIER from "@dimforge/rapier3d-deterministic-compat";
import type { PrivateGame } from "../../src/game.ts";
import {
  type Body,
  gravity,
  type Move,
  type Packet,
  pack,
  type Shape,
  stones,
  sunk,
  trajectory,
  type View,
  velocity,
} from "./shared.ts";

await RAPIER.init();
const { World, ColliderDesc, RigidBodyDesc } = RAPIER;
const tickMs = 40;

export type { Body, Move, Packet, View };
type Piece = Shape & { handle: number };
export type State = { snapshot: string; pieces: Piece[]; view: View; bomb: boolean };

/**
 * Decide a round after a shot lands, or return null. Each round gives both players the same number of shots. After
 * the starter sinks the other crown, that player still gets one shot. Two lost crowns make a draw, 2.
 */
function result(bodies: Body[], round: number, turn: number) {
  const starter = round % 2;
  const lost = sunk(bodies, starter);
  if (!sunk(bodies, 1 - starter)) return lost ? 1 - starter : null;
  if (lost) return 2;
  return turn % 2 === starter ? starter : null;
}

function save(
  world: RAPIER.World,
  pieces: Piece[],
  turn: number,
  elapsed: number,
  bomb: boolean,
  { match, round }: Pick<View, "match" | "round">,
): State {
  const bodies = pieces.map(({ handle, ...piece }) => {
    const body = world.getRigidBody(handle);
    const { x, y, z } = body.translation();
    const q = body.rotation();
    return { ...piece, x: x + 0, y: y + 0, z: z + 0, qx: q.x + 0, qy: q.y + 0, qz: q.z + 0, qw: q.w + 0 };
  });
  return {
    snapshot: Buffer.from(world.takeSnapshot()).toString("base64"),
    pieces,
    bomb,
    view: { match, round, turn, elapsed, winner: elapsed ? null : result(bodies, round, turn), bodies },
  };
}

export function initial(match = 0, round = 0): State {
  const world = new World({ x: 0, y: gravity, z: 0 });
  try {
    world.timestep = tickMs / 2000;
    const pieces: Piece[] = [];
    for (const side of [0, 1]) {
      world.createCollider(ColliderDesc.cuboid(4, 0.5, 3.5).setTranslation(side === 0 ? -10 : 10, -0.5, 0));
      for (const { x, y, z, w, h, d, kind } of stones.filter(stone => stone.side === side)) {
        const body = world.createRigidBody(RigidBodyDesc.dynamic().setTranslation(x, y, z).setSleeping(true));
        world.createCollider(
          ColliderDesc.cuboid(w / 2, h / 2, d / 2).setFriction(kind === "crown" ? 1 : 0.65),
          body,
        );
        pieces.push({ handle: body.handle, w, h, d, side, kind });
      }
    }
    // The players take turns to start.
    return save(world, pieces, round % 2, 0, false, { match, round });
  } finally {
    world.free();
  }
}

// These masses and the blast need more than one shot at power 80 or less. Results change in steps, so check each
// change with the grid of first shots in test/castle-crash.test.ts.
function launch(world: RAPIER.World, pieces: Piece[], move: Move) {
  const origin = trajectory(move, 0);
  const v = velocity(move);
  function shot(radius: number, density: number, spread = 0, anchor = false) {
    const x = origin.x - (anchor ? Math.sign(v.x) * 1.4 : 0);
    const body = world.createRigidBody(
      RigidBodyDesc.dynamic()
        .setCcdEnabled(true)
        .setTranslation(x, origin.y, spread * 0.6)
        .setLinvel(v.x, v.y, v.z + spread),
    );
    world.createCollider(ColliderDesc.ball(radius).setDensity(density), body);
    pieces.push({
      handle: body.handle,
      w: 2 * radius,
      h: 2 * radius,
      d: 2 * radius,
      kind: anchor ? "anchor" : "ball",
      side: move.turn % 2,
    });
    return body;
  }
  switch (move.weapon) {
    case 0:
      shot(0.53, 5);
      break;
    case 1:
      shot(0.43, 4);
      break;
    case 2:
      for (const spread of [-1, 0, 1]) shot(0.29, 18, spread);
      break;
    case 3: {
      const ball = shot(0.68, 2);
      const anchor = shot(0.36, 4, 0, true);
      const centre = { x: 0, y: 0, z: 0 };
      world.createImpulseJoint(RAPIER.JointData.rope(1.4, centre, centre), ball, anchor, true);
      break;
    }
  }
}

function blast(world: RAPIER.World, pieces: Piece[], bomb: RAPIER.RigidBody) {
  const origin = bomb.translation();
  for (const piece of pieces) {
    const body = world.getRigidBody(piece.handle);
    const p = body.translation();
    const x = p.x - origin.x,
      y = p.y - origin.y,
      z = p.z - origin.z;
    const distance = Math.sqrt(x * x + y * y + z * z);
    if (distance >= 4) continue;
    const force = ((4 - distance) * 1.15 * body.mass()) / Math.max(distance, 0.1);
    body.applyImpulse({ x: x * force, y: (y + 0.6) * force, z: z * force }, true);
  }
  world.removeRigidBody(bomb);
}

function legal(state: State, slot: number, move: Move) {
  const { turn, elapsed, winner } = state.view;
  return (
    move.match === state.view.match &&
    move.round === state.view.round &&
    elapsed === 0 &&
    move.turn === turn &&
    (winner !== null || slot === turn % 2)
  );
}

// An idle step keeps its view object. A shot, its landing, a win and a rematch each make a new one.
const sent = new WeakSet<View>();

export const game: PrivateGame<State, Move, Packet> = {
  initial: () => initial(),
  requireFullRoom: true,
  // Send every tick of a shot, and each result at once. Five idle updates a second are enough between shots.
  cadence: {
    every: 5,
    maxCatchUp: 1,
    urgent({ view }) {
      if (sent.has(view)) return false;
      sent.add(view);
      return true;
    },
  },
  tickMs,
  slots: 2,
  legal,
  view: state => pack(state.view),
  accepts(value): value is Move {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const { match, round, aim, power, weapon, turn } = value as Move;
    return (
      Object.keys(value).length === 6 &&
      [match, round, aim, power, weapon, turn].every(Number.isSafeInteger) &&
      match >= 0 &&
      round >= 0 &&
      aim >= -40 &&
      aim <= 40 &&
      power >= 0 &&
      power <= 100 &&
      weapon >= 0 &&
      weapon <= 3 &&
      turn >= 0
    );
  },
  normalizeInput: ({ match, round, aim, power, weapon, turn }) => ({
    match: match + 0,
    round: round + 0,
    aim: aim + 0,
    power: power + 0,
    weapon: weapon + 0,
    turn: turn + 0,
  }),
  step(state, inputs) {
    let { turn, elapsed } = state.view;
    const move = inputs.find((input, slot) => input && legal(state, slot, input));
    if (!elapsed && !move) return { ...state };
    if (state.view.winner !== null) return initial(state.view.match, state.view.round + 1);
    const pieces = [...state.pieces];
    let bomb = state.bomb;
    const world = World.restoreSnapshot(Buffer.from(state.snapshot, "base64"));
    try {
      if (move) {
        launch(world, pieces, move);
        turn++;
        bomb = move.weapon === 1;
      }
      world.step();
      world.step();
      elapsed++;
      const last = pieces.at(-1);
      if (bomb && last) {
        const ball = world.getRigidBody(last.handle);
        const p = ball.translation();
        if ((turn % 2 === 1 ? p.x : -p.x) >= 8.3 || p.y <= -1 || elapsed >= 40) {
          pieces.pop();
          blast(world, pieces, ball);
          bomb = false;
        }
      }
      if (elapsed === 100) {
        elapsed = 0;
        while (pieces.at(-1)?.kind === "ball" || pieces.at(-1)?.kind === "anchor") {
          const piece = pieces.pop();
          if (piece) world.removeRigidBody(world.getRigidBody(piece.handle));
        }
      }
      return save(world, pieces, turn, elapsed, bomb, state.view);
    } finally {
      world.free();
    }
  },
};
