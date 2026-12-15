import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTraceRecorder } from "../../src/testing/trace.ts";
import type { Field, Point } from "./game.ts";
import { gameId, rulesRevision } from "./revision.ts";

/** Pass the result to attachRoom. Only completed rosters produce a file. */
export function createCapture(directory = ".simwren/traces") {
  return (initialState: Field) => {
    const recorder = createTraceRecorder<Field, Point>(gameId, rulesRevision, initialState);
    return {
      record: recorder.record,
      finish() {
        const data = JSON.stringify(recorder.snapshot());
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        const temporary = mkdtempSync(join(directory, ".capture-"));
        try {
          const file = join(temporary, "trace");
          writeFileSync(file, data, { flag: "wx", mode: 0o600 });
          // Publish only a complete file. A hard link cannot replace an earlier capture.
          linkSync(file, join(directory, `${gameId}-${randomUUID()}.json`));
        } finally {
          rmSync(temporary, { recursive: true, force: true });
        }
      },
    };
  };
}
