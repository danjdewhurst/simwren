import { advance, courseOf, hurt, type Player, type State } from "./game.ts";
import { groundTicks, type Move } from "./motion.ts";

/** Try a plan for one runner: hold a direction, wait, then jump with a hold of some ticks. */
type Plan = { x: Move["x"]; after: number; jump: number };
const go: Plan = { x: 1, after: 0, jump: 0 };
const others: Plan[] = [
  { x: 0, after: 0, jump: 0 },
  { x: 0, after: 0, jump: 8 },
  { x: -1, after: 0, jump: 0 },
  { x: -1, after: 0, jump: 8 },
];
const jumps = (after: number) => [8, 4, 1].map((jump): Plan => ({ x: 1, after, jump }));
const onGround = [...Array.from({ length: 11 }, (_, after) => jumps(after)).flat(), ...others];
/** In the air a runner can only steer and hold the jump. */
const inAir = [...jumps(0), ...others];
const horizon = 55;
/** A higher place is worth a part of its height, because it often leads over the next wall. */
const climb = 0.6;

function command(plan: Plan, tick: number, { hold }: Player): Move {
  const jump = !!plan.jump && tick >= plan.after && tick < plan.after + plan.jump;
  return { x: plan.x, jump, presses: jump && !hold.jump ? (hold.presses + 1) % 256 : hold.presses };
}

/** Look ahead until the runner stands again. A plan that ends in a danger scores nothing. */
function score(state: State, slot: number, plan: Plan) {
  const course = courseOf(state);
  let player = state.players[slot] as Player;
  let air = false;
  for (let tick = 0; tick < horizon; tick++) {
    player = advance(course, player, command(plan, tick, player));
    if (hurt(course, state.clock + tick + 1, player)) return -Infinity;
    // A mushroom leads almost 100 units up, and the bot plans again on the way.
    if (player.vy < -15) return player.x - (player.y - 99) * climb - tick * 0.5;
    const stands = player.ground === groundTicks;
    air ||= tick >= plan.after && !stands;
    if (stands && (plan.jump ? air : tick > 12)) return player.x - player.y * climb - tick * 0.5;
  }
  return -Infinity;
}

/** Run to the right and look ahead for sea, thorns and thornbacks. */
function runner(slot: number, delay: number) {
  return (state: State): Move | null => {
    const player = state.players[slot];
    if (!player) return null;
    const { hold } = player;
    // The second bot starts later. It still says that it is here.
    if (state.over || player.home || state.clock < delay)
      return { x: 0, jump: false, presses: state.over > 40 ? (hold.presses + 1) % 256 : hold.presses };
    // Release the button after a landing, so the next jump is a new press.
    if (hold.jump && player.ground === groundTicks) return { ...hold, jump: false };
    // The later form of one plan is often another plan of the list.
    const scores = new Map<string, number>();
    const rate = (plan: Plan) => {
      const key = `${plan.x},${plan.after},${plan.jump}`;
      const value = scores.get(key) ?? score(state, slot, plan);
      scores.set(key, value);
      return value;
    };
    let best = go;
    let most = rate(go);
    // Search only if the runner cannot simply go on.
    if (most > player.x - player.y * climb + 40) return command(go, 0, player);
    let rank = -1;
    for (const plan of player.ground ? onGround : inAir) {
      const value = rate(plan);
      if (value === -Infinity) continue;
      // An input can reach the room late, so prefer a jump that also works two ticks later. Wait only without a jump.
      const later = { ...plan, after: plan.after + 2 };
      const next = !player.ground ? 1 : plan.x < 1 ? 0 : rate(later) > -Infinity ? 2 : 1;
      if (next < rank || (next === rank && value <= most)) continue;
      [best, most, rank] = [plan, value, next];
    }
    return command(best, 0, player);
  };
}
export const bots = [runner(0, 0), runner(1, 20)];
