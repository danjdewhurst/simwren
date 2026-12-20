import RAPIER from "@dimforge/rapier3d-deterministic-compat";
import type { PrivateGame } from "../../src/game.ts";
import { gravity, type Move, trajectory, velocity } from "./shared.ts";

await RAPIER.init();
const { World, ColliderDesc, RigidBodyDesc } = RAPIER;
const tickMs = 40;

export type { Move };
export type Body = {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  w: number;
  h: number;
  d: number;
  kind: "block" | "crown" | "ball" | "anchor";
  side: number;
};
export type View = {
  match: number;
  round: number;
  turn: number;
  elapsed: number;
  winner: number | null;
  bodies: Body[];
};
type Piece = Pick<Body, "w" | "h" | "d" | "kind" | "side"> & { handle: number };
export type State = { snapshot: string; pieces: Piece[]; view: View; bomb: boolean };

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
  const lost = bodies.filter(body => body.kind === "crown" && body.y <= -1);
  const winner = lost.length === 2 ? 2 : lost[0] ? 1 - lost[0].side : null;
  return {
    snapshot: Buffer.from(world.takeSnapshot()).toString("base64"),
    pieces,
    bomb,
    view: { match, round, turn, elapsed: winner === null ? elapsed : 0, winner, bodies },
  };
}

export function initial(match = 0, round = 0): State {
  const world = new World({ x: 0, y: gravity, z: 0 });
  try {
    world.timestep = tickMs / 2000;
    const pieces: Piece[] = [];
    for (const side of [0, 1]) {
      const sign = side === 0 ? -1 : 1;
      const centre = 10 * sign;
      world.createCollider(ColliderDesc.cuboid(4, 0.5, 3.5).setTranslation(centre, -0.5, 0));
      function block(
        x: number,
        y: number,
        z: number,
        w: number,
        h: number,
        d: number,
        kind: Body["kind"] = "block",
      ) {
        const body = world.createRigidBody(RigidBodyDesc.dynamic().setTranslation(x, y, z).setSleeping(true));
        world.createCollider(ColliderDesc.cuboid(w / 2, h / 2, d / 2).setFriction(0.65), body);
        pieces.push({ handle: body.handle, w, h, d, side, kind });
      }
      for (const z of [-2.25, 0, 2.25]) {
        const x = z === 0 ? centre : centre - sign * 0.85;
        const levels = z === 0 ? 5 : 3;
        for (let i = 0; i < levels; i++) {
          for (const offset of [-0.46, 0.46]) {
            if (i % 2 === 0) block(x + offset, i + 0.5, z, 0.91, 1, 1.84);
            else block(x, i + 0.5, z + offset, 1.84, 1, 0.91);
          }
        }
        block(x, levels + 0.25, z, 2.1, 0.5, 2.1);
        for (const dx of [-0.76, 0.76]) {
          for (const dz of [-0.76, 0.76]) block(x + dx, levels + 0.8, z + dz, 0.56, 0.6, 0.56);
        }
      }
      block(centre, 6, 0, 1, 1, 1, "crown");
    }
    return save(world, pieces, 0, 0, false, { match, round });
  } finally {
    world.free();
  }
}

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
      shot(0.53, 7.5);
      break;
    case 1:
      shot(0.43, 6);
      break;
    case 2:
      for (const spread of [-1, 0, 1]) shot(0.29, 24, spread);
      break;
    case 3: {
      const ball = shot(0.68, 5);
      const anchor = shot(0.36, 12, 0, true);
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
    const force = ((4 - distance) * 1.8 * body.mass()) / Math.max(distance, 0.1);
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

export const game: PrivateGame<State, Move, View> = {
  initial: () => initial(),
  requireFullRoom: true,
  cadence: { every: 1, maxCatchUp: 1 },
  tickMs,
  slots: 2,
  legal,
  view: state => state.view,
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
