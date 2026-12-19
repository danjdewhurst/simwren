import { existsSync } from "node:fs";
import type { createRoomHost } from "../../src/server/host.ts";
import { listenHost } from "../../src/server/listen.ts";
import { openPrivateDatabase } from "../../src/server/sqlite.ts";

export type Ticket = { generation: number; roomId: string; tick: number };

// One trusted local controller, one match per private directory. Keep the
// ownership lock until the host has stopped and SQLite has closed its journal.
export async function takeOver(
  path: string,
  expected: Ticket | undefined,
  open: () => ReturnType<typeof createRoomHost>,
) {
  if (expected && (!Number.isSafeInteger(expected.tick) || expected.tick < 0))
    throw new Error("Invalid transfer tick.");
  if (expected && (!existsSync(path) || !existsSync(path + ".owner")))
    throw new Error("Missing transfer files.");
  if (!expected && existsSync(path)) throw new Error("Refuse to replace an existing match.");
  const owner = openPrivateDatabase(path + ".owner");
  let host: ReturnType<typeof createRoomHost> | undefined;
  try {
    owner.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;");
    if (!expected)
      owner.exec("CREATE TABLE owner_v1 (generation INTEGER NOT NULL); INSERT INTO owner_v1 VALUES (0)");
    const generation = expected?.generation ?? 0;
    if (
      !Number.isSafeInteger(generation) ||
      generation < 0 ||
      generation >= Number.MAX_SAFE_INTEGER ||
      owner.prepare("UPDATE owner_v1 SET generation=generation+1 WHERE generation=?").run(generation)
        .changes !== 1
    )
      throw new Error("Stale transfer.");
    host = open();
    const [room] = host.rooms.list();
    if (
      expected &&
      (!room || room.roomId !== expected.roomId || room.tick < expected.tick || room.phase !== "paused")
    )
      throw new Error("Missing or stale match.");
    host.rooms.setDraining(!!expected);
    // Commit before opening a port. A failed bind consumes this generation too.
    owner.exec("COMMIT");
    const listener = await listenHost(host, 0, "127.0.0.1");
    const rooms = host.rooms;
    function drain() {
      const [room] = rooms.list();
      // An initial creator can disconnect before the guest ever confirms.
      // A played tick proves that both seats reached the durable checkpoint.
      if (!room || room.phase === "waiting" || (!expected && room.phase === "paused" && !room.tick))
        throw new Error("No active match to transfer.");
      rooms.setDraining(true);
      return { generation: generation + 1, roomId: room.roomId, tick: room.tick };
    }
    return {
      port: listener.port,
      drain,
      async release() {
        const ticket = drain();
        // close() synchronously stops the simulation before its first await.
        await listener.close();
        owner.close();
        return ticket;
      },
    };
  } catch (error) {
    await host?.rooms.stop();
    owner.close();
    throw error;
  }
}

// Only the supervisor may reconcile a lost readiness response. It must first
// confirm the candidate exited. A concurrent owner keeps this read locked.
export function reconcile(path: string, pending: Ticket): Ticket {
  if (!existsSync(path + ".owner")) throw new Error("Missing ownership record.");
  const owner = openPrivateDatabase(path + ".owner");
  try {
    const generation = owner.prepare("SELECT generation FROM owner_v1").get()?.generation;
    if (generation !== pending.generation && generation !== pending.generation + 1)
      throw new Error("Unrelated generation.");
    return { ...pending, generation };
  } finally {
    owner.close();
  }
}
