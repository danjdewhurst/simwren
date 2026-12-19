import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTraceRecorder } from "../../src/testing/trace.ts";
import { publishTrace } from "../../src/trace-file.ts";
import type { Field, Point } from "./game.ts";
import { gameId, rulesRevision } from "./revision.ts";

/** The private host supplies its room ID. Single-room rosters get a fresh file ID. */
export function createCapture(path = ".simwren/traces") {
  const directory = resolve(path);
  return (
    initialState: Field,
    roomId: string = randomUUID(),
    start?: { restored: boolean; recovery?: { tick: number; segmentId: string } },
  ) => {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(roomId)) {
      throw new Error("Use the server-assigned UUID for a private capture.");
    }
    const segment = start?.recovery;
    if (
      segment &&
      (!Number.isSafeInteger(segment.tick) || segment.tick < 0 || !/^[a-f0-9-]{36}$/.test(segment.segmentId))
    )
      throw new Error("Use server-assigned capture segment metadata.");
    const suffix = segment ? `-from-${segment.tick}-${segment.segmentId}` : "";
    const recorder = createTraceRecorder<Field, Point>(gameId, rulesRevision, initialState, {
      restored: start?.restored === true,
    });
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
        publishTrace(join(directory, `${gameId}-${roomId}${suffix}.json`), recorder.snapshot());
      },
    };
  };
}
