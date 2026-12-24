import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

export const bounded = { timeout: 15_000 };

// Remove directories after every host has stopped and finished its writes.
const temporary: string[] = [];
after(() => {
  for (const path of temporary) rmSync(path, { recursive: true, force: true });
});

export function directory() {
  const path = mkdtempSync(join(tmpdir(), "simwren-saves-"));
  temporary.push(path);
  return join(path, "saves");
}

export function saveFiles(path: string) {
  return readdirSync(path).filter(name => name.endsWith(".json"));
}

const realTimeout = setTimeout;
/** Wait in real time, even while a test mocks the timers. */
export const delay = (ms: number) => new Promise<void>(resolve => realTimeout(resolve, ms));

/** Wait for a host state that has no event. */
export async function poll(check: () => boolean) {
  const deadline = performance.now() + 4000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error("The host did not reach the expected state.");
    await delay(10);
  }
}
