// Optional real-time check. Each cycle exercises one five-minute invitation lifetime.
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createTideCall, type View } from "../examples/tide-call/game.ts";
import { createRoomHost } from "../src/server/host.ts";
import { peer } from "./room-peer.ts";

const cycles = Number(process.argv[2] ?? "1");
if (!Number.isInteger(cycles) || cycles < 1 || cycles > 24) throw new Error("Choose 1–24 cycles.");
const base = createTideCall("session");
let deals = 0;
const { server, sockets, rooms } = createRoomHost(
  {
    ...base,
    initial: () => createTideCall("session-" + ++deals).initial(),
  },
  {},
  { maxRooms: 4 },
);

async function check(url: string) {
  const begin = performance.now();
  async function untilTime(offset: number) {
    await delay(Math.max(0, begin + offset - performance.now()));
  }
  async function duel() {
    const a = peer<View>(url, { type: "create" });
    await a.until(f => f.phase === "waiting");
    assert(a.seat.invite);
    const b = peer<View>(url, { type: "join", invite: a.seat.invite });
    await Promise.all([a, b].map(p => p.until(f => f.phase === "playing")));
    return { a, b };
  }
  // One private decision remains locked across all cycles and interruptions.
  const hold = await duel();
  const decision = hold.a.frame.state.actions[0];
  assert(decision);
  hold.a.send(decision);
  await hold.a.until(f => f.state.pending === decision.card);
  for (let cycle = 0; cycle < cycles; cycle++) {
    const start = cycle * 300_000;
    const game = await duel();
    const unused = peer<View>(url, { type: "create" });
    await unused.until(f => f.phase === "waiting");
    const lost = await duel();
    lost.b.socket.terminate();
    await lost.a.until(f => f.phase === "paused");
    const token = hold.a.seat.token;
    hold.a.socket.terminate();
    const paused = await hold.b.until(f => f.phase === "paused");
    assert.equal(paused.state.pending, null);
    assert.equal(rooms.list().length, 4);

    // Allow different numbers of heartbeats to pass during the outage.
    await untilTime(start + ([2_000, 17_000, 35_000, 55_000][cycle % 4] ?? 2_000));
    hold.a = peer<View>(url, { type: "resume", token });
    const back = await hold.a.until(f => f.phase === "playing");
    assert.equal(back.slot, 0);
    assert.equal(back.roomId, paused.roomId);
    assert.equal(back.state.pending, decision.card);
    assert.equal(back.state.dealId, decision.dealId);
    assert(back.tick >= paused.tick);
    assert.equal(await peer(url, { type: "resume", token }).closed, 4003);
    assert.equal(await lost.a.closed, 4003);
    assert.equal(await peer(url, { type: "resume", token: lost.b.seat.token }).closed, 4003);

    for (let round = 1; round <= 5; round++) {
      await untilTime(start + round * 58_000);
      const { a, b } = game;
      const before = a.frame.tick;
      a.send(decision);
      assert.equal((await a.until(f => f.tick >= before + 2)).state.pending, null);
      const choice = a.frame.state.actions[0];
      assert(choice);
      a.send(choice);
      await a.until(f => f.state.pending === choice.card);
      assert.equal(b.frame.state.pending, null);
      b.send(b.frame.state.actions[0]);
      await Promise.all([a, b].map(p => p.until(f => f.state.last?.round === round)));
      assert.equal(hold.b.frame.state.round, 1);
      assert.equal(hold.b.frame.state.pending, null);
      assert.equal(hold.a.frame.state.pending, decision.card);
    }
    assert(game.a.frame.state.winner !== null);
    assert.deepEqual(game.a.frame.state.scores, game.b.frame.state.scores);
    assert(rooms.close(game.a.frame.roomId));
    assert.equal(await game.b.closed, 4004);
    assert.equal(await unused.closed, 4003);
    assert.equal(rooms.list().length, 1);
    console.log(
      JSON.stringify({
        cycle: cycle + 1,
        cycles,
        matchFinished: true,
        seatRestored: true,
        expiryChecked: true,
      }),
    );
  }
  hold.b.send(hold.b.frame.state.actions[0]);
  const reveal = await hold.a.until(f => f.state.round === 2);
  assert.equal(reveal.state.last?.cards[0], decision.card);
  assert(rooms.close(reveal.roomId));
  assert.deepEqual(rooms.list(), []);
  console.log(JSON.stringify({ ok: true, cycles, roomsRemaining: rooms.list().length }));
}

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  await check("ws://127.0.0.1:" + address.port + "/play");
} finally {
  rooms.stop();
  for (const socket of sockets.clients) socket.terminate();
  sockets.close();
  server.close();
}
