import { createFairPlay } from "../../src/fair-play.ts";
import { acceptsCommand, type Game } from "../../src/game.ts";

type Command = "walk" | "fire" | "portal";
const game: Game<{ x: number; charge: boolean }, Command> = {
  slots: 1,
  tickMs: 100,
  initial: () => ({ x: 0, charge: true }),
  accepts: (value): value is Command => value === "walk" || value === "fire" || value === "portal",
  legal: (state, _slot, input) => input !== "portal" || state.charge,
  step: (state, [input]) => ({
    x: state.x + (input === "portal" ? 20 : input === "walk" ? 1 : 0),
    charge: state.charge && input !== "portal",
  }),
};

// Revision 1. Each frame represents server arrivals and trusted host events.
interface Frame {
  arrivals: unknown[];
  resumed?: boolean;
  fault?: number;
}
export const fixtures: Record<string, Frame[]> = {
  burst: [{ arrivals: ["walk", "walk", "walk"] }],
  latency: [{ arrivals: [] }, { arrivals: ["walk", "walk", "walk", "walk"] }],
  reconnect: [{ arrivals: ["fire"] }, { arrivals: ["fire"], resumed: true }],
  teleport: [{ arrivals: ["portal"] }],
  impossible: [{ arrivals: ["walk"], fault: 12 }],
  rapid: [{ arrivals: ["fire"] }, { arrivals: ["fire"] }],
  invalid: [{ arrivals: ["portal"] }, { arrivals: ["portal", { slot: 3 }] }],
};

export function replay(frames: Frame[], burstAllowance = 0) {
  const monitor = createFairPlay({
    maxCommandsPerTick: 3,
    burstAllowance,
    maxDistancePerTick: 1,
    minActionTicks: 3,
  });
  let state = game.initial();
  for (const [index, frame] of frames.entries()) {
    let validCommands = 0;
    let selected: Command | null = null;
    for (const input of frame.arrivals) {
      if (acceptsCommand(game, state, 0, input)) {
        validCommands++;
        selected = input;
      }
    }
    const next = game.step(state, [selected]);
    const actual = { ...next, x: next.x + (frame.fault ?? 0) };
    monitor.observe({
      tick: index + 1,
      validCommands,
      invalidCommands: frame.arrivals.length - validCommands,
      distance: Math.abs(actual.x - state.x),
      acted: selected === "fire",
      exempt: { movement: selected === "portal" && actual.x === next.x, actionTiming: frame.resumed },
    });
    state = actual;
  }
  return monitor.snapshot();
}
