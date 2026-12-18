import type { Game } from "../../src/game.ts";
import { enablePlugin, type Plugin } from "../../src/plugins.ts";
import { columns, type Field, type Point, game as seedDash } from "../seed-dash/game.ts";
import { rulesRevision as baseRevision } from "../seed-dash/revision.ts";

type Targets = readonly (Point | null)[];

const mirror: Plugin<Targets, Targets> = {
  manifest: { id: "mirror-dash", version: "1.0.0", api: 1, capability: "game.step" },
  activate() {
    return {
      run(targets) {
        return targets.map(point => (point === null ? null : { x: columns - 1 - point.x, y: point.y }));
      },
    };
  },
};

/** Enable mirrored controls for one match or replay. The host still owns movement and scores. */
export function enableMirrorDash() {
  const request = { id: "mirror-dash", version: "1.0.0", capability: "game.step" } as const;
  const plugin = enablePlugin(request, [mirror]);
  const game: Game<Field, Point> = {
    ...seedDash,
    step(state, inputs) {
      const targets = plugin.run(inputs);
      if (
        targets.length !== inputs.length ||
        inputs.some((point, slot) =>
          point === null ? targets[slot] !== null : !seedDash.accepts(targets[slot]),
        )
      ) {
        throw new Error("Invalid mirrored targets. Check the mirror-dash plugin.");
      }
      return seedDash.step(state, targets);
    },
  };
  return {
    game,
    rulesRevision: `${baseRevision}+${request.id}@${request.version}`,
    unload: () => plugin.unload(),
  };
}
