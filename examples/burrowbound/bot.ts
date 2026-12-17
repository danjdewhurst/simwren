import type { Input, State } from "./game.ts";

// Follow the two clear rows beside the centre. Leave each row for its
// pressure plate, wait for the latch, then meet at the exit.
function move(state: State, slot: number): Input | null {
  const player = state.players[slot];
  const plate = state.plates[slot];
  if (!player || !plate || state.outcome || !player.hp) return null;
  const { x, y } = player;
  if (state.enemies.some(enemy => Math.abs(enemy.x - x) + Math.abs(enemy.y - y) === 1)) return "act";

  const target = state.open ? state.exit : plate;
  const lane = state.exit.y + (slot === 0 ? -1 : 1);
  const turn = state.open ? target.x - 1 : target.x;
  const targetY = x >= turn ? target.y : lane;
  if (y !== targetY) return y < targetY ? "down" : "up";
  if (x !== target.x) return x < target.x ? "right" : "left";
  return null;
}

export const bots = [0, 1].map(slot => (state: State) => move(state, slot));

export function moves(state: State): (Input | null)[] {
  return bots.map(bot => bot(state));
}
