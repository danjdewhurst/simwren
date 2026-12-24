import assert from "node:assert/strict";
import { once } from "node:events";
import type { TestContext } from "node:test";
import type { createRoomHost } from "../src/server/host.ts";
import type { Tally } from "./save-game.ts";
import { closePeers, peer } from "./room-peer.ts";

export async function serve(t: TestContext, host: ReturnType<typeof createRoomHost>) {
  const { server, sockets, rooms } = host;
  t.after(async () => {
    const stopped = Promise.all([once(server, "close"), once(sockets, "close")]);
    const saved = rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await Promise.all([stopped, closePeers()]);
    await saved;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: t.signal });
  const address = server.address();
  assert(address && typeof address === "object");
  return "ws://127.0.0.1:" + address.port + "/play";
}

/** Admit two players to one room. Each request may carry a profile key. */
export async function pair(url: string, first?: string, second?: string) {
  const a = peer<Tally>(url, { type: "create", ...(first ? { profile: first } : {}) });
  await a.until(f => f.phase === "waiting");
  const invite = a.seat.invite;
  assert(invite);
  const b = peer<Tally>(url, { type: "join", invite, ...(second ? { profile: second } : {}) });
  await Promise.all([a, b].map(p => p.until(f => f.phase === "playing")));
  return { a, b };
}

/** Score one point per tick until the slot reaches the target. */
export async function score(player: ReturnType<typeof peer<Tally>>, target: number) {
  const slot = player.frame.slot;
  while ((player.frame.state.points[slot] ?? 0) < target) {
    const before = player.frame.state.points[slot] ?? 0;
    player.send(1);
    await player.until(f => (f.state.points[slot] ?? 0) > before);
  }
}
