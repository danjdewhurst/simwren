import { once } from "node:events";
import { WebSocket } from "ws";
import { createSeedDashHost } from "../examples/seed-dash/serve.ts";
import { createYardHost } from "../examples/lantern-yard/serve.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createTideCall, defaultSeed, type View } from "../examples/tide-call/game.ts";
import { createReplay } from "../src/client/ui/replay.ts";
import type { Snapshot } from "../src/game.ts";

function frame(tick: number): Snapshot<number> {
  return { tick, slot: 0, connected: [true, true], state: tick };
}

test("replay needs positive finite intervals and handles empty and single-frame windows", () => {
  for (const invalid of [0, -1, Infinity, NaN]) {
    assert.throws(() => createReplay(invalid), RangeError);
    assert.throws(() => createReplay(50, invalid), RangeError);
  }
  const replay = createReplay<number>(50, 10);
  replay.seek(100);
  replay.play(0, 1);
  assert.deepEqual([replay.first, replay.last, replay.tick], [0, 0, 0]);
  assert.equal(replay.active, false);
  assert.equal(replay.view(0), undefined);
  replay.receive(frame(4));
  replay.receive(frame(5));
  replay.seek(-1);
  replay.play(10, 1);
  assert.equal(replay.playing, false);
  assert.equal(replay.view(20)?.tick, 5);
});

test("the default window includes exactly 30 seconds and holds the prior view across gaps", () => {
  const replay = createReplay<number>(50);
  for (const tick of [9, 10, 12, 610]) replay.receive(frame(tick));
  assert.deepEqual([replay.first, replay.last, replay.tick], [10, 610, 610]);
  replay.seek(-1);
  assert.equal(replay.view(0)?.tick, 10);
  replay.seek(11.75);
  assert.equal(replay.tick, 11);
  assert.equal(replay.view(0)?.tick, 10);
  replay.seek(999);
  assert.equal(replay.view(0)?.tick, 610);
});

test("pause and speed changes preserve fractional ticks and playback stops on the final frame", () => {
  const replay = createReplay<number>(100);
  for (let i = 20; i <= 25; i++) replay.receive(frame(i));
  replay.play(1000, 1);
  assert.equal(replay.view(1150)?.tick, 21);
  replay.pause();
  assert.equal(replay.view(4000)?.tick, 21);
  replay.play(4000, 0.5);
  assert.equal(replay.view(4099)?.tick, 21);
  assert.equal(replay.view(4100)?.tick, 22);
  replay.play(4200, 1);
  assert.equal(replay.view(4250)?.tick, 23);
  replay.seek(24);
  assert.equal(replay.playing, false);
  replay.play(5000, 0.5);
  assert.equal(replay.view(5199)?.tick, 24);
  assert.equal(replay.view(5200)?.tick, 25);
  assert.equal(replay.active, true);
  assert.equal(replay.playing, false);
  replay.play(6000, 1);
  assert.equal(replay.view(6000)?.tick, 20);
});

test("live updates replace repeated ticks and evict history without changing a frozen clip", () => {
  const replay = createReplay<number>(50, 100);
  for (const tick of [4, 5, 6]) replay.receive(frame(tick));
  replay.seek(6);
  replay.receive({ ...frame(6), state: 99 });
  assert.equal(replay.view(0)?.state, 6);
  replay.live();
  replay.seek(6);
  assert.equal(replay.view(0)?.state, 99);
  for (const tick of [7, 8, 9, 10]) replay.receive(frame(tick));
  replay.seek(0);
  assert.equal(replay.view(0)?.tick, 4);
  assert.equal(replay.last, 6);
  replay.play(100, 1);
  replay.live();
  assert.equal(replay.view(200), undefined);
  assert.equal(replay.playing, false);
  assert.deepEqual([replay.first, replay.last, replay.tick], [8, 10, 10]);
  replay.seek(0);
  assert.equal(replay.view(200)?.tick, 8);
});

test("match and roster changes discard both windows, even during playback", () => {
  for (const next of [
    frame(1),
    { ...frame(6), connected: [true, false] },
    { ...frame(6), connected: [true] },
    { ...frame(6), chatRevision: 4 },
    { ...frame(5), epoch: 2 },
    { ...frame(6), tick: undefined },
  ]) {
    const replay = createReplay<number>(50);
    replay.receive(frame(4));
    replay.receive(frame(5));
    replay.play(0, 1);
    replay.receive(next);
    assert.equal(replay.active, false);
    assert.equal(replay.playing, false);
    replay.seek(0);
    assert.equal(replay.view(0)?.tick, next.tick);
    replay.reset();
    replay.seek(0);
    assert.equal(replay.view(0), undefined);
    assert.equal(replay.last, 0);
  }
});

test("changing seats cannot reveal a prior player's private hand", () => {
  const game = createTideCall(defaultSeed);
  const deal = game.initial();
  const replay = createReplay<View>(game.tickMs);
  for (const slot of [0, 1]) {
    replay.receive({ ...frame(slot), slot, state: game.view(deal, slot) });
    assert.equal(replay.active, false);
    replay.seek(0);
    const state = replay.view(0)?.state;
    assert(state);
    assert.deepEqual(state.hand, deal.hands[slot]);
    assert(!("hands" in state || "seed" in state));
  }
});

test("replay hosts disconnect a slow viewer before it can miss a roster reset", {
  timeout: 10000,
}, async t => {
  for (const host of [createSeedDashHost, createYardHost]) {
    const { server, sockets } = host();
    t.after(() => {
      for (const peer of sockets.clients) peer.terminate();
      sockets.close();
      server.close();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const client = new WebSocket("ws://127.0.0.1:" + address.port + "/play");
    await once(client, "message");
    const peer = [...sockets.clients][0];
    assert(peer);
    Object.defineProperty(peer, "bufferedAmount", { value: 65537 });
    await once(client, "close");
  }
});
