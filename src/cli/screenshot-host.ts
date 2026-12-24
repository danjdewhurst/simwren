import { parentPort, workerData } from "node:worker_threads";
import { startDevHost } from "../dev.ts";
import type { Project } from "../project.ts";
import { gameFailure } from "./commands.ts";
import { assetFailure, importProject } from "./project.ts";

/** A recorded state to draw instead of the live room. */
export interface RecordedView {
  gameId: string;
  state: unknown;
  tick: number;
  slot: number;
}

/** Return the one frame that the page receives. Send no other part of the trace. */
function recordedFrame(project: Project, { gameId, state, tick, slot }: RecordedView) {
  if (project.gameId !== gameId)
    return {
      ok: false as const,
      code: "unknown-game",
      reason: "The trace belongs to another game.",
      nextStep: "Run screenshot in the original game directory.",
    };
  if (!project.snapshot)
    return {
      ok: false as const,
      code: "config",
      reason: "This project does not support screenshot --trace.",
      nextStep: "Update the project SDK.",
    };
  try {
    return { ok: true as const, frame: JSON.stringify(project.snapshot(state, slot, tick)) };
  } catch (error) {
    if (error instanceof RangeError && /^Choose a slot /.test(error.message))
      return { ok: false as const, code: "usage", reason: "Invalid --slot.", nextStep: error.message };
    return gameFailure(error, true);
  }
}

// One worker owns the room, including any project timers, until capture finishes.
const build = await importProject();
const view: RecordedView | null = workerData;
const recorded = build.ok && view ? recordedFrame(build.project, view) : undefined;
if (!build.ok) parentPort?.postMessage(build);
else if (recorded && !recorded.ok) parentPort?.postMessage(recorded);
else {
  try {
    const host = await startDevHost(build.project);
    parentPort?.postMessage({ ok: true, port: host.port, frame: recorded?.frame });
  } catch (error) {
    // An asset file can change after the parent checked the list.
    const failure = assetFailure(error);
    if (!failure) throw error;
    parentPort?.postMessage(failure);
  }
}
