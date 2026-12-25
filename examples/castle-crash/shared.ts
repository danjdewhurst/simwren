export type Move = { match: number; round: number; aim: number; power: number; weapon: number; turn: number };
export type Shape = {
  w: number;
  h: number;
  d: number;
  kind: "block" | "crown" | "ball" | "anchor";
  side: number;
};
export type Body = Shape & {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
};
export type View = {
  match: number;
  round: number;
  turn: number;
  elapsed: number;
  winner: number | null;
  bodies: Body[];
};
/** The view on the wire. Both sides know the castle stones, so only a shot needs its shapes. */
export type Packet = Omit<View, "bodies"> & { shots: Shape[]; poses: number[] };

export const gravity = -16;

export function velocity(move: Move) {
  const speed = 7.75 + move.power * 0.05;
  return {
    x: move.turn % 2 === 0 ? speed : -speed,
    y: 9.75 + move.power * 0.05,
    z: (move.aim * speed) / 170,
  };
}

// Centre of the shot before contact, in seconds from release.
export function trajectory(move: Move, t: number) {
  const v = velocity(move);
  return {
    x: (move.turn % 2 === 0 ? -7 : 7) + v.x * t,
    y: 1.6 + v.y * t + (gravity * t * t) / 2,
    z: v.z * t,
  };
}

/** The stones of both castles in body order. A shot adds its bodies after them. */
export const stones: (Shape & { x: number; y: number; z: number })[] = [];
for (const side of [0, 1]) {
  const sign = side === 0 ? -1 : 1;
  const centre = 10 * sign;
  function block(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    kind: Shape["kind"] = "block",
  ) {
    stones.push({ x, y, z, w, h, d, side, kind });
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

/** Whether the crown of this side fell into the sea. */
export function sunk(bodies: readonly Body[], side: number) {
  return bodies.some(body => body.kind === "crown" && body.side === side && body.y <= -1);
}

/** Whether this shot, waiting or in flight, is the reply that ends the round. The starter already sank the crown. */
export function lastShot({ round, turn, elapsed, winner, bodies }: View) {
  const starter = round % 2;
  return winner === null && sunk(bodies, 1 - starter) && (elapsed === 0 || turn % 2 === starter);
}

/** Choose a bot shot. It starts low with a bomb, then moves each shot toward the crown with a small error. */
export function botShot({ match, round, turn, bodies }: View): Move {
  const shot = Math.floor((turn - (round % 2)) / 2);
  const side = turn % 2;
  const crown = bodies.find(body => body.kind === "crown" && body.side !== side);
  // The power whose path passes closest to the height of the crown.
  let best = 65;
  let gap = Infinity;
  for (let power = 0; crown && power <= 100; power++) {
    const move = { match, round, turn, weapon: 0, aim: 0, power };
    const { x } = velocity(move);
    const miss = Math.abs(trajectory(move, (crown.x - trajectory(move, 0).x) / x).y - crown.y);
    if (miss < gap) {
      gap = miss;
      best = power;
    }
  }
  const near = Math.min(shot / 3, 1);
  const error = (step: number) => (((match * 5 + round * 3 + turn) * step) % 7) - 3;
  const within = (value: number, low: number, high: number) =>
    Math.min(Math.max(Math.round(value), low), high);
  return {
    match,
    round,
    turn,
    weapon: shot === 0 ? 1 : ([0, 2, 3][(round + shot) % 3] ?? 0),
    aim: within((crown?.z ?? 0) * 10 * near + error(3), -40, 40),
    power: within(65 + (best - 65) * near + error(2), 0, 100),
  };
}

// Whole thousandths: millimetres for a position and about 0.1 degrees for a rotation.
const round = (value: number) => Math.round(value * 1000) + 0;

/** Round a copy for the network. The simulation keeps its exact numbers. */
export function pack({ bodies, ...view }: View): Packet {
  return {
    ...view,
    shots: bodies.slice(stones.length).map(({ w, h, d, kind, side }) => ({ w, h, d, kind, side })),
    poses: bodies.flatMap(({ x, y, z, qx, qy, qz, qw }) => [x, y, z, qx, qy, qz, qw].map(round)),
  };
}

export function unpack({ shots, poses, ...view }: Packet): View {
  const bodies = [...stones, ...shots].map(({ w, h, d, kind, side }, i) => {
    const [x = 0, y = 0, z = 0, qx = 0, qy = 0, qz = 0, qw = 0] = poses
      .slice(i * 7, i * 7 + 7)
      .map(value => value / 1000);
    return { w, h, d, kind, side, x, y, z, qx, qy, qz, qw };
  });
  return { ...view, bodies };
}
