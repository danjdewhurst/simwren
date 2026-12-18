import type { Assignment, BalanceMatch } from "../../src/balance.ts";

interface Race {
  finish: number;
  left: number;
  right: number;
}

function strategy(name: string) {
  if (name === "steady") return () => 2;
  if (name === "burst") return (_state: Race, tick: number) => (tick % 2 ? 3 : 1);
  if (name === "idle") return () => null;
  throw new Error("Select steady, burst or idle");
}

export function createMatch({ variant, seed, seats }: Assignment): BalanceMatch<Race, number> {
  if (variant !== "control" && variant !== "head-start") throw new Error("Select control or head-start");
  const done = (state: Race) => Math.max(state.left, state.right) >= state.finish;
  return {
    game: {
      slots: 2,
      tickMs: 100,
      initial: () => ({
        finish: 12 + ((Math.imul(seed, 2654435761) >>> 0) % 19),
        left: variant === "head-start" ? 4 : 0,
        right: 0,
      }),
      accepts: (value): value is number => value === 1 || value === 2 || value === 3,
      step: (state, [a, b]) => ({ ...state, left: state.left + (a ?? 0), right: state.right + (b ?? 0) }),
    },
    bots: seats.map(strategy),
    done,
    outcome: state => ({
      objective: done(state),
      winner: state.left === state.right ? null : state.left > state.right ? 0 : 1,
    }),
  };
}
