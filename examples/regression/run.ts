import { existsSync, realpathSync } from "node:fs";
import type { PrivateGame } from "../../src/game.ts";
import { reviewReplayFix, type Trace } from "../../src/testing/index.ts";

type State = { score: number; hand: string };
const state = (score: number) => ({ score, hand: "secret-card" });
const broken: PrivateGame<State, number, number> = {
  slots: 1,
  tickMs: 100,
  initial: () => state(0),
  view: s => s.score,
  accepts: (input): input is number => input === 1 || input === 2 || input === 0,
  step: (s, [points]) => state(points === 0 ? 0 : s.score + Math.min(points ?? 0, 1)),
};
const fixed = {
  ...broken,
  step: (s: State, [points]: readonly (number | null)[]) => state(points === 0 ? 0 : s.score + (points ?? 0)),
};
const trace: Trace<State, number> = {
  version: 1,
  gameId: "bonus",
  rulesRevision: "v1",
  initialState: state(0),
  steps: [
    { inputs: [1], expectedState: state(1) },
    { inputs: [2], expectedState: state(2) },
    { inputs: [0], expectedState: state(0) },
  ],
};
export const example = {
  trace,
  expected: [state(1), state(3), state(0)],
  current: { rules: broken, revision: "v1" },
  proposed: {
    rules: fixed,
    revision: "v2",
    patch: "- s.score + Math.min(points ?? 0,1)\n+ s.score + (points ?? 0)",
  },
  controls: [
    {
      ...trace,
      steps: [
        { inputs: [1], expectedState: state(1) },
        { inputs: [1], expectedState: state(2) },
      ],
    },
  ],
};
const main = process.argv[1];
if (import.meta.main ?? (main && existsSync(main) && import.meta.filename === realpathSync(main))) {
  const { report } = reviewReplayFix(example);
  console.log(JSON.stringify(report, null, 2));
  if (!report.verified) process.exitCode = 1;
}
