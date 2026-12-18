import { simulate } from "../../src/game.ts";
import { explore, runBots, type Exploration } from "../../src/testing/index.ts";
import { createGame, type Move, type State } from "./game.ts";
import { sample } from "./sample.ts";

const right = { x: 1, z: 0 };
const down = { x: 0, z: 1 };

export function course(coop: boolean, broken: boolean) {
  const game = createGame(
    {
      ...sample,
      heights: sample.heights.map(row => row.map(() => 0)),
      spawns: [
        { x: 2, z: 4 },
        { x: 2, z: 8 },
      ],
      objects: [
        { asset: "crate", x: 4, z: coop ? 8 : 4, role: coop ? "trigger" : "switch", channel: 1 },
        { asset: "crate", x: 6, z: 4, role: "door", channel: broken ? 2 : 1 },
        { asset: "crate", x: 8, z: 4, role: "objective" },
        { asset: "crate", x: 10, z: 4 },
      ],
      gems: [{ x: 8, z: 6 }],
    },
    !coop,
  );

  const plan: Exploration<State, Move> = {
    seed: 138,
    maxActions: 3000,
    timeLimitMs: 5000,
    objectives: [
      { name: "open", progress: s => Number(s.objects[1]?.active) },
      { name: "checkpoint", progress: s => Number(s.objects[2]?.active) },
      { name: "finish", progress: s => Number(s.won) },
    ],
    areas: s =>
      s.players.flatMap((p, i) => (i === 0 || s.joined[i] ? [`${Math.round(p.x)},${Math.round(p.z)}`] : [])),
    candidates(s) {
      const choices: (Move | null)[][] = [[right, null]];
      if (coop && !s.objects[0]?.active) choices.push([right, right], [null, right]);
      if (s.objects[2]?.active) choices.push([down, null]);
      return choices;
    },
    check: s =>
      s.objects[0]?.active && !s.objects[1]?.active ? "Powered control did not open the door" : undefined,
  };
  return { game, plan };
}

export function trial(coop: boolean, broken: boolean) {
  const { game, plan } = course(coop, broken);
  const report = explore(game, plan);
  const replay = simulate(game, report.frames);
  const baseline = new Set(plan.areas(game.initial()));
  runBots(game, {
    bots: [() => right, () => null],
    maxTicks: report.actions,
    done: s => s.won,
    onStep(_, state) {
      for (const area of plan.areas(state)) baseline.add(area);
    },
  });
  return {
    coop,
    broken,
    report,
    baselineAreas: baseline.size,
    replayWon: replay.won,
    replayDefect: plan.check?.(replay),
  };
}
