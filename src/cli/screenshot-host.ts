import { parentPort } from "node:worker_threads";
import { startDevHost } from "../dev.ts";
import { prepareProject } from "./project.ts";

// One worker owns the room, including any project timers, until capture finishes.
const build = await prepareProject();
if (build.ok) {
  const host = await startDevHost(build.project);
  parentPort?.postMessage({ ok: true, port: host.port });
} else {
  parentPort?.postMessage(build);
}
