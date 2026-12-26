import { defineProject } from "../../src/project.ts";
import { bots } from "./bot.ts";
import { game, goal, harbour, hull, type Move, rocks } from "./game.ts";

export const project = defineProject(game, {
  gameId: "harbour-run",
  rulesRevision: "2",
  bots,
  maxTicks: 1200,
  done: state => state.winner !== null,
  // Every contact restores the previous position, so nothing may ever overlap.
  invariant({ boats, scores }) {
    for (const [slot, { x, z, speed }] of boats.entries()) {
      if (rocks.some(rock => Math.hypot(rock.x - x, rock.z - z) < rock.radius + hull))
        return `Boat ${slot} is inside a rock`;
      const along = Math.max(0, Math.abs(x) - harbour.length);
      if (Math.hypot(along, z) > harbour.radius - hull) return `Boat ${slot} is outside the harbour`;
      if (Math.abs(speed) > 14) return `Boat ${slot} sails at ${speed} m/s`;
    }
    const [a, b] = boats;
    if (a && b && Math.hypot(a.x - b.x, a.z - b.z) < 2 * hull) return "The boats overlap";
    if (scores.some(score => score > goal) || scores.every(score => score === goal)) return "Too many points";
    return undefined;
  },
  commands: () => [0, 100].flatMap(throttle => [-100, 0, 100].map((steer): Move => ({ throttle, steer }))),
  report: ({ winner, clock, scores }) => ({ winner, seconds: (clock * game.tickMs) / 1000, scores }),
});
