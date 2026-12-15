import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTraceRecorder } from "../../src/testing/trace.ts";
import { publishTrace } from "../../src/trace-file.ts";
import type { Field, Point } from "./game.ts";
import { gameId, rulesRevision } from "./revision.ts";

/** Pass the result to attachRoom. Only completed rosters produce a file. */
export function createCapture(path = ".simwren/traces") {
  const directory = resolve(path);
  return (initialState: Field) => {
    const recorder = createTraceRecorder<Field, Point>(gameId, rulesRevision, initialState);
    let ticks = 0;
    return {
      record(inputs: readonly (Point | null)[], state: Field) {
        if (++ticks > 14400) throw new Error("Capture reached the 30-minute limit");
        recorder.record(inputs, state);
      },
      finish() {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        const info = lstatSync(directory);
        if (
          !info.isDirectory() ||
          (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
        ) {
          throw new Error("Use a private capture directory");
        }
        if (
          readdirSync(directory).filter(name => name.startsWith(gameId + "-") && name.endsWith(".json"))
            .length >= 100
        ) {
          throw new Error("Capture directory reached the 100-file limit");
        }
        publishTrace(join(directory, `${gameId}-${randomUUID()}.json`), recorder.snapshot());
      },
    };
  };
}
