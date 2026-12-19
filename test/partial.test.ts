import assert from "node:assert/strict";
import test from "node:test";
import { partialDecoder } from "../src/client/rooms.ts";
import { partialStream } from "../src/server/rooms.ts";
import type { RoomSnapshot } from "../src/room.ts";

function frame(
  tick: number,
  entities: { id: number; x: number }[] = [],
  critical: number[] = [],
): RoomSnapshot<unknown> {
  return {
    type: "snapshot",
    roomId: "trial",
    slot: 0,
    connected: [true],
    phase: "playing",
    epoch: 1,
    tick,
    state: { entities, critical },
  };
}
function parse(value: string | false | undefined) {
  assert(value);
  return JSON.parse(value);
}
test("sleep, movement, exit, deletion and re-entry reconstruct in projection order", () => {
  const stream = partialStream();
  const decode = partialDecoder(() => assert.fail());
  const a = { id: 1, x: 0 },
    b = { id: 2, x: 1 };
  for (const [tick, entities] of [[a, b], [a, b], [b, { ...a, x: 4 }], [a], [], [b, a]].entries()) {
    const packet = parse(stream.encode(frame(tick, entities), 0));
    if (tick === 1) assert.deepEqual(packet.changed, []);
    if (tick === 3) assert.deepEqual(packet.removed, [2]);
    assert.deepEqual(decode(packet)?.state, { entities });
  }
  assert.throws(() => decode({ version: 2 }));
  assert.equal(stream.encode(frame(10, Array(4097).fill(a)), 0), false);
});
test("omissions, backlog and resume restore full state and deduplicate events", () => {
  const stream = partialStream();
  const seen: number[] = [];
  const decode = partialDecoder(tick => seen.push(tick));
  const send = (tick: number) => parse(stream.encode(frame(tick, [], [tick]), 0));
  decode(send(1));
  send(2);
  assert.equal(decode(send(3)), undefined);
  stream.reset();
  decode(send(4));
  stream.acknowledge(4);
  assert.equal(stream.encode(frame(5, [], [5]), 65537), undefined);
  stream.encode(frame(6, [], [6]), 0, true, false);
  const recovered = send(7);
  assert.equal(recovered.base, null);
  decode(recovered);
  const resumed = parse(stream.encode({ ...frame(7), epoch: 2 }, 0, false));
  assert.equal(resumed.base, null);
  decode(resumed);
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6, 7]);
  for (let i = 8; i <= 11; i++) assert.equal(stream.encode(frame(i), 65537), i === 11 ? false : undefined);
  const stalled = partialStream();
  for (let i = 1; i < 64; i++) assert(stalled.encode(frame(i, [], [i]), 0));
  assert.equal(stalled.encode(frame(64, [], [64]), 0), false);
  assert.equal(parse(stalled.encode(frame(64), 0, false)).retained.length, 64);
});
