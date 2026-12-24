import { writeFileSync } from "node:fs";
import { takeOver } from "../examples/host/handoff.ts";
import type { Game, PrivateGame } from "../src/game.ts";
import { createRoomHost } from "../src/server/host.ts";
import { listenHost } from "../src/server/listen.ts";

export const game: Game<number, number> = {
  slots: 2,
  tickMs: 25,
  initial: () => 0,
  accepts: (x): x is number => x === 1,
  step: (value, frame) => value + (frame[0] ?? 0),
};

export function recovery(path: string) {
  return { path, gameId: "counter-v1", acceptsState: (x: unknown): x is number => Number.isSafeInteger(x) };
}

if (process.send && process.argv[1] === import.meta.filename && process.argv[2] && !process.argv[3]) {
  const host = createRoomHost(game, {}, { recovery: recovery(process.argv[2]) });
  const { port } = await listenHost(host, 0, "127.0.0.1");
  process.send(port);
}

// Private trial. Each seat can redeem each consecutive action ID exactly once.
export const rewards: PrivateGame<number[], number, number> = {
  slots: 2,
  tickMs: 25,
  initial: () => [0, 0],
  accepts: (x): x is number => Number.isSafeInteger(x) && Number(x) > 0,
  legal: (scores, slot, id) => id === (scores[slot] ?? 0) + 1,
  step: (scores, frame) => scores.map((score, i) => score + Number(frame[i] != null)),
  view: (scores, slot) => scores[slot] ?? 0,
};

export function rewardsHost(path: string, revision = "rewards-v1") {
  return createRoomHost(
    rewards,
    {},
    {
      maxRooms: 1,
      onEvent(event) {
        if (revision === "pause-test" && event.type === "disconnected" && event.phase !== "playing")
          writeFileSync(path + ".paused", "");
      },
      recovery: {
        path,
        gameId: revision.startsWith("drop-") ? "rewards-v1" : revision,
        acceptsState: (s): s is number[] =>
          Array.isArray(s) && s.length === 2 && s.every(n => Number.isSafeInteger(n) && n >= 0),
      },
    },
  );
}

async function transferWorker(path: string) {
  const expected = process.argv[4] ? JSON.parse(process.argv[4]) : undefined;
  const worker = await takeOver(path, expected, () => rewardsHost(path, process.argv[5]));
  let skip = process.argv[5] === "drop-drain";
  process.on("message", async (message: unknown) => {
    if (!message || typeof message !== "object" || !("id" in message) || !("command" in message)) return;
    const { id, command } = message;
    try {
      if (command === "drain") {
        const result = worker.drain();
        if (skip) {
          skip = false;
          return;
        }
        process.send?.({ id, result });
      }
      if (command === "release") {
        const ticket = await worker.release();
        process.send?.({ id, result: ticket }, () => process.disconnect());
      }
    } catch {
      process.send?.({ id, result: "refused" });
    }
  });
  if (process.argv[5] === "drop-ready") writeFileSync(path + ".taken", "");
  else process.send?.(worker.port);
}
if (
  process.send &&
  process.argv[1] === import.meta.filename &&
  process.argv[2] &&
  process.argv[3] === "transfer"
) {
  process.once("disconnect", () => process.exit());
  await transferWorker(process.argv[2]).catch(() => process.send?.("refused", () => process.disconnect()));
}
