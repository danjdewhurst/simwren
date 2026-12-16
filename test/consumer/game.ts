import type { PrivateGame } from "simwren";

export const game: PrivateGame<{ hidden: number }, number, string> = {
  slots: 2,
  requireFullRoom: true,
  inputPolicy: "first",
  tickMs: 100,
  initial: () => ({ hidden: 0 }),
  accepts: (v): v is number => v === 1,
  view: (_state, slot) => String(slot),
  step: (s, inputs) => ({ hidden: s.hidden + (inputs[0] ?? 0) }),
};
