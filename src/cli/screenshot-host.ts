import { parentPort, workerData } from "node:worker_threads";
import { errorDetail, startDevHost, startFileHost } from "../dev.ts";
import type { Project } from "../project.ts";
import type { ClientModules } from "../server/client-files.ts";
import { printDetail, projectFailure } from "./commands.ts";
import { assetFailure, importProject } from "./project.ts";

/** A recorded state to draw instead of the live room. */
export interface RecordedView {
  gameId: string;
  state: unknown;
  tick: number;
  slot: number;
}

/** The parent built the project, so the worker gets the client modules of that build. */
export interface CaptureInput {
  view?: RecordedView;
  modules: ClientModules;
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
    const snapshot = project.snapshot(state, slot, tick);
    // A custom adapter can return anything. Another player's view must not pass as the requested one.
    if (snapshot?.slot !== slot || snapshot.tick !== tick || snapshot.state === undefined)
      return {
        ok: false as const,
        code: "config",
        reason: "The project returned no snapshot for this tick and slot.",
        nextStep: "Return the snapshot of the requested player from snapshot() in simwren.ts.",
      };
    return { ok: true as const, frame: JSON.stringify(snapshot) };
  } catch (error) {
    if (error instanceof RangeError && /^Choose a slot /.test(error.message))
      return { ok: false as const, code: "usage", reason: "Invalid --slot.", nextStep: error.message };
    return projectFailure(error);
  }
}

// Project code can also throw later, for example in a timer. The parent sees only that the worker stopped.
process.on("uncaughtExceptionMonitor", error => printDetail(errorDetail(error)));
// One worker owns the host, including any project timers, until capture finishes.
const build = await importProject();
// The command can see the exit of a worker before its last message. Stay alive until it stops this worker, so a
// refusal keeps its code. Start after the import, because a stalled import shows only when the worker runs dry.
parentPort?.on("message", () => {});
const { view, modules }: CaptureInput = workerData;
const recorded = build.ok && view ? recordedFrame(build.project, view) : undefined;
if (!build.ok) parentPort?.postMessage(build);
else if (recorded && !recorded.ok) parentPort?.postMessage(recorded);
else {
  try {
    // A recorded view needs the client files but no room.
    const port = recorded
      ? await startFileHost(modules)
      : (await startDevHost(build.project, 0, modules)).port;
    parentPort?.postMessage({ ok: true, port, frame: recorded?.frame });
  } catch (error) {
    // An asset file can change after the parent checked the list.
    const failure = assetFailure(error);
    if (!failure) throw error;
    parentPort?.postMessage(failure);
  }
}
