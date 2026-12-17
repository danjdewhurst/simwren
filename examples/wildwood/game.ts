import {
  type Character,
  type CharacterInput,
  createCharacter,
  type Surface,
  stepCharacter,
} from "../../src/character.ts";
import type { Game } from "../../src/game.ts";

/** World-space direction in integer hundredths. */
// Zero is idle. Retries of the same jump share a positive press ID.
export type Move = Omit<CharacterInput, "jump"> & { jump: number };
export type Player = Character & { lastJump: number; yaw: number; motion: "idle" | "walk" | "run" | "jump" };
export type State = { players: Player[]; collected: boolean[]; won: boolean; resetIn: number };

export const terrain: Surface[] = [
  { x: 0, z: 2, width: 16, depth: 12, top: 0 },
  { x: 0, z: -6, width: 4, depth: 4, top: 0.5, rise: 1 },
  { x: 0, z: -11, width: 4, depth: 6, top: 1 },
  ...Array.from({ length: 4 }, (_, i) => ({
    x: 0,
    z: -14.5 - i,
    width: 4,
    depth: 1,
    top: 1.25 + i / 4,
  })),
  { x: 0, z: -25, width: 14, depth: 10, top: 2 },
];

const trunks: [number, number][] = [
  [-6, 6],
  [-7, 1],
  [-4.5, -3],
  [5, 5],
  [6.5, 2],
  [5, -2],
  [-5, -21],
  [-6, -25],
  [-4.5, -29],
  [6, -22],
  [4.5, -27],
];
export const trees: Surface[] = trunks.map(([x, z]) => ({
  x,
  z,
  width: 0.7,
  depth: 0.7,
  top: z < -20 ? 6 : 4,
}));
const world = [...terrain, ...trees];

export const gems = [
  { x: 0, y: 0.9, z: 0 },
  { x: 0, y: 1.4, z: -6 },
  { x: 0, y: 1.9, z: -11 },
  { x: 0, y: 2.65, z: -16 },
  { x: 0, y: 2.9, z: -24 },
];

function spawn(slot: number): Player {
  return { ...createCharacter(slot * 1.4, 0, 4), lastJump: 0, yaw: Math.PI, motion: "idle" };
}

export function move(player: Player, input: Move | null, slot: number): Player {
  const command = input ?? { x: 0, z: 0, jump: 0, sprint: false };
  const lastJump = Math.max(command.jump, player.lastJump);
  // A new ID is a fresh press even if the transport coalesced the release.
  const next = stepCharacter(
    { ...player, jumpHeld: false },
    { ...command, jump: lastJump > player.lastJump, x: command.x / 100, z: command.z / 100 },
    world,
  );
  if (next.y < -4) return { ...spawn(slot), lastJump };
  const dx = next.x - player.x;
  const dz = next.z - player.z;
  const moved = dx !== 0 || dz !== 0;
  const yaw = moved ? Math.atan2(dx, dz) : player.yaw;
  const motion = !next.grounded ? "jump" : !moved ? "idle" : command.sprint ? "run" : "walk";
  return { ...next, lastJump, yaw, motion };
}

export const game: Game<State, Move> = {
  tickMs: 40,
  slots: 2,
  initial: () => ({
    players: [spawn(0), spawn(1)],
    collected: gems.map(() => false),
    won: false,
    resetIn: 0,
  }),
  accepts(value): value is Move {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const { x, z, jump, sprint } = value as Move;
    return (
      Number.isInteger(x) &&
      Math.abs(x) <= 100 &&
      Number.isInteger(z) &&
      Math.abs(z) <= 100 &&
      Number.isSafeInteger(jump) &&
      jump >= 0 &&
      typeof sprint === "boolean" &&
      Object.keys(value).length === 4
    );
  },
  normalizeInput: ({ x, z, jump, sprint }) => ({ x: x + 0, z: z + 0, jump: jump + 0, sprint }),
  step(state, inputs) {
    if (state.won) return state.resetIn === 1 ? this.initial() : { ...state, resetIn: state.resetIn - 1 };
    const players = state.players.map((player, i) => move(player, inputs[i] ?? null, i));
    const collected = gems.map(
      (gem, i) =>
        state.collected[i] ||
        players.some(p => (p.x - gem.x) ** 2 + (p.z - gem.z) ** 2 + (p.y + 0.9 - gem.y) ** 2 <= 0.8 ** 2),
    );
    const won = collected.every(Boolean);
    return { players, collected, won, resetIn: won ? 5000 / this.tickMs : 0 };
  },
};
