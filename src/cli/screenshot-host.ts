import { parentPort } from "node:worker_threads";
import { startDevHost } from "../dev.ts";
import { importProject } from "./project.ts";

// One worker owns the room, including any project timers, until capture finishes.
const build = await importProject();
if (build.ok) {
  const host = await startDevHost(build.project);
  parentPort?.postMessage({ ok: true, port: host.port });
} else {
  parentPort?.postMessage(build);
}
