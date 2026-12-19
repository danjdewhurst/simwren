import { partialStream } from "../../src/server/rooms.ts";
import { partialDecoder } from "../../src/client/rooms.ts";
import type { RoomSnapshot } from "../../src/room.ts";
import assert from "node:assert/strict";
import { type PrivateGame, projectInterest } from "../../src/game.ts";
import { createMatch } from "../../src/server/match.ts";

const slots = 8;
const ticks = 120;
const period = 10;
const connected = Array<boolean>(slots).fill(true);
const entities = Array.from({ length: 4096 }, (_, id) => ({
  id,
  x: id % 32,
  y: Math.floor(id / 32) % 32,
  region: Math.floor(id / 1024),
  owner: id % 5 === 0 ? id % slots : null,
}));
type Entity = (typeof entities)[number];
type View = Omit<Entity, "owner">;

function scene(filtered: boolean): PrivateGame<number, never, View[]> {
  return {
    slots,
    tickMs: 50,
    initial: () => 0,
    accepts: (_): _ is never => false,
    step: tick => tick + 1,
    view(tick, slot) {
      const visible = ({ id, x, y, region, owner }: Entity) =>
        owner === null || owner === slot ? { id, x, y, region } : null;
      if (!filtered) return projectInterest(entities, visible, {});
      return projectInterest(entities, visible, {
        region: (slot + Math.floor(tick / period)) % 4,
        distance: { from: { x: (slot * 4 + tick) % 32, y: 16 }, radius: 6 },
        relevant: e => e.id === slot,
      });
    },
  };
}

function measure(filtered: boolean, count: number) {
  const match = createMatch(scene(filtered));
  const bytesPerPlayer = connected.map(() => 0);
  const recovery: number[] = [];
  let cpuUs = 0;
  for (let tick = 1; tick <= count; tick++) {
    const stepStart = performance.now();
    const start = process.cpuUsage();
    match.advance();
    const sentAt: number[] = [];
    const frames = connected.map((_, slot) => {
      const json = JSON.stringify({ ...match.snapshot(slot, connected), tick: match.tick, ack: 0 });
      const bytes = Buffer.byteLength(json);
      bytesPerPlayer[slot] = (bytesPerPlayer[slot] ?? 0) + bytes;
      if (tick % period === 0) sentAt.push(performance.now() - stepStart);
      return json;
    });
    const cpu = process.cpuUsage(start);
    cpuUs += cpu.user + cpu.system;
    // Discard the prior frames. The first snapshot after a region jump must stand alone.
    if (tick % period !== 0) continue;
    const decoded = frames.map((json, slot) => {
      const decodeStart = performance.now();
      const snapshot = JSON.parse(json);
      recovery.push((sentAt[slot] ?? 0) + (performance.now() - decodeStart));
      return snapshot;
    });
    for (const [slot, frame] of decoded.entries()) {
      assert.equal(frame.tick, tick);
      assert.equal(frame.slot, slot);
      const region = (slot + tick / period) % 4;
      const expected = entities.filter(
        e =>
          (e.owner === null || e.owner === slot) &&
          (!filtered ||
            e.id === slot ||
            (e.region === region && (e.x - ((slot * 4 + tick) % 32)) ** 2 + (e.y - 16) ** 2 <= 36)),
      );
      assert.deepEqual(
        frame.state,
        expected.map(({ id, x, y, region }) => ({ id, x, y, region })),
      );
    }
  }
  recovery.sort((a, b) => a - b);
  return {
    bytesPerPlayer,
    hostCpuMs: cpuUs / 1000,
    recoverySamples: recovery.length,
    recoveryP95Ms: recovery[Math.ceil(recovery.length * 0.95) - 1],
  };
}

function idleCrowd(slot: number) {
  const stream = partialStream();
  const decode = partialDecoder(() => assert.fail());
  const visible = scene(true).view(0, slot);
  let fullBytes = 0,
    partialBytes = 0;
  for (let tick = 1; tick <= ticks; tick++) {
    const state = { entities: visible.map((entity, i) => (i === 0 ? { ...entity, x: tick } : entity)) };
    const frame: RoomSnapshot<typeof state> = {
      type: "snapshot",
      phase: "playing",
      slot,
      connected,
      tick,
      epoch: 1,
      roomId: "crowd",
      ack: 0,
      state,
    };
    const json = stream.encode(frame, 0);
    assert(json);
    assert.deepEqual(decode(JSON.parse(json)), frame);
    fullBytes += Buffer.byteLength(JSON.stringify(frame));
    partialBytes += Buffer.byteLength(json);
  }
  assert(partialBytes < fullBytes);
  return { slot, count: visible.length, fullBytes, partialBytes };
}

measure(false, period);
measure(true, period);
const full = measure(false, ticks);
const filtered = measure(true, ticks);
assert(filtered.bytesPerPlayer.every((n, i) => n < (full.bytesPerPlayer[i] ?? 0)));
console.log(
  JSON.stringify({
    slots,
    ticks,
    entities: entities.length,
    teleportEveryTicks: period,
    full,
    filtered,
    idle: connected.map((_, i) => idleCrowd(i)),
  }),
);
