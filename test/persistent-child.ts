import { createPersistentRoomHost, type RoomOptions } from "../src/server/index.ts";
import { listenHost } from "../src/server/listen.ts";
import { type Tally, tally, tallySaves } from "./save-game.ts";

export type Database = Parameters<typeof createPersistentRoomHost>[2]["database"];

export async function start(
  database: Database,
  options: Pick<RoomOptions<Tally, number>, "capture" | "reconnectMs" | "partial"> & {
    cadence?: typeof tally.cadence;
    batch?: typeof tally.batch;
    rules?: Partial<typeof tally>;
  } = {},
  restored?: () => void,
) {
  const { gameId, progress, accepts, restore } = tallySaves({
    async read() {
      throw new Error("Unexpected separate read");
    },
    async write() {
      throw new Error("Unexpected separate write");
    },
  });
  const { cadence, batch, rules, ...roomOptions } = options;
  const host = await createPersistentRoomHost(
    options.partial
      ? {
          ...tally,
          cadence: { every: 2 },
          view: (state: Tally, slot: number) => ({ entities: [], critical: [slot, state.steps] }),
        }
      : { ...tally, ...rules, ...(batch ? { batch } : {}), ...(cadence ? { cadence } : {}) },
    {},
    {
      database,
      ...roomOptions,
      saves: {
        gameId,
        progress,
        accepts,
        restore(state, slot, progress) {
          restored?.();
          return restore(state, slot, progress);
        },
      },
      recovery: {
        gameId,
        acceptsState: (value: unknown): value is Tally =>
          !!value &&
          typeof value === "object" &&
          "points" in value &&
          Array.isArray(value.points) &&
          value.points.length === tally.slots &&
          value.points.every(Number.isSafeInteger) &&
          "steps" in value &&
          Number.isSafeInteger(value.steps),
      },
      verifyScore: (before, after, slot) => (after.points[slot] ?? 0) > (before.points[slot] ?? 0),
    },
  );
  const listener = await listenHost(host, 0, "127.0.0.1");
  return { rooms: host.rooms, port: listener.port, close: listener.close };
}

if (process.send && process.argv[1] === import.meta.filename && process.argv[2]) {
  const { port } = await start({ path: process.argv[2] });
  process.send(port);
}
