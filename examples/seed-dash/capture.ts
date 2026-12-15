import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, readdirSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTraceRecorder } from "../../src/testing/trace.ts";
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
        const data = JSON.stringify(recorder.snapshot());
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
        const temporary = mkdtempSync(join(directory, ".capture-"));
        try {
          const file = join(temporary, "trace");
          writeFileSync(file, data, { flag: "wx", mode: 0o600 });
          // Publish only a complete file. A hard link cannot replace an earlier capture.
          linkSync(file, join(directory, `${gameId}-${randomUUID()}.json`));
        } finally {
          try {
            rmSync(temporary, { recursive: true, force: true });
          } catch {
            console.error("Could not remove capture temporary data. Check .capture-* directories.");
          }
        }
      },
    };
  };
}
