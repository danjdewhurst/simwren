import { existsSync, realpathSync } from "node:fs";
import { acceptsCommand } from "../../src/game.ts";
import type { Character, RpgInput } from "../../src/rpg.ts";
import { encodeSave, decodeSave } from "../../src/server/saves.ts";
import { createTraceRecorder, replayTrace } from "../../src/testing/index.ts";
import { game, rpg, saves } from "./game.ts";

export function runCamp() {
  const profile = "a".repeat(64);
  const arrival = rpg.grant(game.initial(), "arrival");
  if (!arrival) throw new Error("Missing camp arrival reward");
  const text = encodeSave(saves.gameId, profile, saves.progress(arrival, 0));
  const progress = decodeSave(text, saves.gameId, profile, saves.accepts);
  const start = saves.restore(game.initial(), 0, progress);
  return ["blade", "shield"].map(id => {
    const recorder = createTraceRecorder<Character, RpgInput>(saves.gameId, start.revision, start, {
      restored: true,
    });
    let state = start;
    for (const input of [
      { kind: "use", id: "train" },
      { kind: "unlock", id },
    ] as const) {
      if (!acceptsCommand(game, state, 0, input)) throw new Error("Camp command rejected");
      state = game.step(state, [input]);
      recorder.record([input], state);
    }
    const trace = recorder.snapshot();
    const replay = replayTrace(game, trace, start.revision, start);
    if (!replay.ok) throw new Error(`Camp replay failed at tick ${replay.tick}`);
    return { id, stats: rpg.stats(state), replay, trace };
  });
}

const main = process.argv[1];
if (import.meta.main ?? (main && existsSync(main) && import.meta.filename === realpathSync(main)))
  console.log(JSON.stringify(runCamp()));
