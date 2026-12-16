import { parentPort } from "node:worker_threads";
import { startDevHost } from "../dev.ts";
import { assetFailure, importProject } from "./project.ts";

// One worker owns the room, including any project timers, until capture finishes.
const build = await importProject();
if (build.ok) {
  try {
    const host = await startDevHost(build.project);
    parentPort?.postMessage({ ok: true, port: host.port });
  } catch (error) {
    // An asset file can change after the parent checked the list.
    const failure = assetFailure(error);
    if (!failure) throw error;
    parentPort?.postMessage(failure);
  }
} else {
  parentPort?.postMessage(build);
}
