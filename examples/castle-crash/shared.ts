export type Move = { match: number; round: number; aim: number; power: number; weapon: number; turn: number };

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
