import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import type { TestContext } from "node:test";
import type { DevStatus } from "../src/devtools/model.ts";

import { devEvents } from "./dev-events.ts";

type Status = DevStatus;

/**
 * Start `simwren dev` in a fixture. Wait for readiness and connect to its events.
 * `extra` holds the fields that the flags add to the ready JSON.
 */
export async function startDev(
  t: TestContext,
  cwd: string,
  bin: string,
  flags: string[] = [],
  extra: Record<string, unknown> = {},
) {
  const child = spawn(process.execPath, [bin, "dev", "--port", "0", "--json", ...flags], { cwd });
  const exited = once(child, "close");
  t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
  let stderr = "";
  const listeners = new Set<() => void>();
  child.stderr.on("data", chunk => {
    stderr += chunk;
    for (const listener of listeners) listener();
  });
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(lines, "line", { signal: t.signal }),
    exited.then(() => assert.fail(stderr)),
  ]);
  const { port, url, ...ready } = JSON.parse(line);
  assert.equal(url, `http://127.0.0.1:${port}/`);
  assert.deepEqual(ready, { ok: true, ready: true, ...extra });
  const events = devEvents(`ws://127.0.0.1:${port}/simwren-dev/events`);
  t.after(() => events.socket.terminate());
  /** Wait until stderr matches. Pipe data can arrive a little after the event that caused it. */
  async function waitForStderr(pattern: RegExp) {
    while (!pattern.test(stderr)) {
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          listeners.delete(wake);
          resolve();
        };
        listeners.add(wake);
        exited.then(() => reject(new Error(`dev exited before ${pattern}: ${stderr}`)));
      });
    }
    return stderr;
  }
  return {
    child,
    exited,
    port: port as number,
    until: (match: (status: Status) => boolean = () => true) => events.until<Status>("status", match),
    simulation: (match: (data: Status["simulation"]) => boolean) =>
      events.until<Status["simulation"]>("simulation", match),
    waitForStderr,
    stderr: () => stderr,
  };
}
