import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import type { Points } from "./save-game.ts";

/** Start a separate host process. A delay holds each save write for that many milliseconds. */
export async function hostProcess(t: TestContext, path: string, delay = 0) {
  const script = fileURLToPath(new URL("./save-host.ts", import.meta.url));
  const child = spawn(process.execPath, [script, path, String(delay)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  // Wait for stdout to drain as well as process exit before checking the stop message.
  const closed = new Promise<number | null>(resolve => child.once("close", resolve));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  });
  const lines = createInterface({ input: child.stdout });
  const saved: Points[] = [];
  const changes = new EventTarget();
  let port = 0;
  let stopped = false;
  lines.on("line", line => {
    const message = JSON.parse(line);
    if (message.ready) port = message.port;
    if (message.saved) saved.push(message.saved);
    if (message.stopped) stopped = true;
    changes.dispatchEvent(new Event("change"));
  });
  const signal = AbortSignal.timeout(5000);
  let failure: Error | undefined;
  child.on("error", error => {
    failure = error;
    changes.dispatchEvent(new Event("change"));
  });
  while (!port) {
    if (failure) throw failure;
    await once(changes, "change", { signal });
  }
  return {
    saved,
    url: `ws://127.0.0.1:${port}/play`,
    async saves(check: (saved: Points[]) => boolean) {
      const deadline = AbortSignal.timeout(4000);
      while (!check(saved)) await once(changes, "change", { signal: deadline });
    },
    async stop() {
      child.kill("SIGTERM");
      const code = await closed;
      assert.equal(code, 0);
      assert(stopped);
    },
  };
}
