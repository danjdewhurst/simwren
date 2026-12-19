import { once } from "node:events";
import type { SaveStore } from "../src/server/saves.ts";
import type { Points } from "./save-game.ts";

/** Observe each attempt separately from completed writes. */
export function observed(store: SaveStore) {
  type Attempt = {
    id: string;
    points: number;
    status: "pending" | "disk full" | "saved" | "error";
    error?: unknown;
  };
  const attempts: Attempt[] = [];
  const writes: Points[] = [];
  const changes = new EventTarget();
  let failing = false;
  const disk = {
    attempts,
    writes,
    beforeWrite: undefined as ((attempt: Readonly<Attempt>) => Promise<void>) | undefined,
    fail(value: boolean) {
      failing = value;
    },
    async until(check: (writes: Points[]) => boolean) {
      const signal = AbortSignal.timeout(4000);
      for (;;) {
        const unexpected = attempts.find(attempt => attempt.status === "error");
        if (unexpected) throw unexpected.error;
        if (check(writes)) return;
        await once(changes, "change", { signal });
      }
    },
    store: {
      close: () => store.close?.() ?? Promise.resolve(),
      read: (game, key) => store.read(game, key),
      async write(game, key, text) {
        const progress: Points = JSON.parse(text).progress;
        const attempt: Attempt = { id: key, points: progress.points, status: "pending" };
        attempts.push(attempt);
        try {
          if (disk.beforeWrite) await disk.beforeWrite(attempt);
          if (failing) {
            attempt.status = "disk full";
            throw new Error("Disk full");
          }
          await store.write(game, key, text);
          attempt.status = "saved";
          writes.push(progress);
        } catch (error) {
          if (attempt.status !== "disk full") {
            attempt.status = "error";
            attempt.error = error;
          }
          throw error;
        } finally {
          changes.dispatchEvent(new Event("change"));
        }
      },
    } satisfies SaveStore,
  };
  return disk;
}
