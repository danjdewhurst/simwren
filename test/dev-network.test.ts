import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { formatBytes, heavyTraffic, trafficMeter, trafficText } from "../src/devtools/model.ts";
import type { PrivateGame } from "../src/game.ts";
import { createHost } from "../src/server/host.ts";
import { canReportTraffic, fillSeats, observeSteps } from "../src/server.ts";
import { host, skipCompile } from "./watch-fixture.ts";

/** Join a room and keep the size of each message. `text` counts UTF-8 bytes, not characters. */
async function join(t: TestContext, port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/play`);
  t.after(() => socket.terminate());
  const sizes: number[] = [];
  const closed = once(socket, "close");
  let last = "";
  let at = 0;
  socket.on("message", (data: Buffer) => {
    sizes.push(data.length);
    last = data.toString();
    at = performance.now();
  });
  async function count(least: number) {
    while (sizes.length < least) await once(socket, "message", { signal: t.signal });
  }
  await count(1);
  return { socket, sizes, closed, count, last: () => JSON.parse(last), at: () => at };
}

test("the meter gives the latest size and the mean rate of five seconds for each player", () => {
  const meter = trafficMeter();
  assert.deepEqual(meter.summary(0), []);
  meter.sent(1, 700, 0);
  // One snapshot is no rate yet, so the first second counts as a full one.
  assert.deepEqual(meter.summary(0), [{ slot: 1, snapshotBytes: 700, bytesPerSecond: 700 }]);
  for (let at = 100; at <= 9900; at += 100) meter.sent(0, at === 9900 ? 50 : 1000, at);
  // 49 snapshots of 1000 bytes and one of 50 in the last 5 seconds. Player 2 got nothing in that time.
  assert.deepEqual(meter.summary(9900), [{ slot: 0, snapshotBytes: 50, bytesPerSecond: 9810 }]);
  // Without new snapshots the rate falls, and then the player is gone.
  assert.equal(meter.summary(12_400)[0]?.bytesPerSecond, 4810);
  assert.deepEqual(meter.summary(14_900), []);
  meter.sent(0, 10, 20_000);
  meter.reset();
  assert.deepEqual(meter.summary(20_000), []);
});

test("the network panel names each rate, a heavy player and a host without data", () => {
  assert.deepEqual([0, 999, 1000, 22_700, 99_949, 99_950, 568_000].map(formatBytes), [
    "0 B",
    "999 B",
    "1.0 KB",
    "22.7 KB",
    "99.9 KB",
    "100 KB",
    "568 KB",
  ]);
  const player = (slot: number, bytesPerSecond: number) => ({ slot, snapshotBytes: 1200, bytesPerSecond });
  const light = trafficText([player(0, 900), player(2, heavyTraffic)]);
  assert.deepEqual(light, {
    rows: [
      ["Player 1", "1.2 KB · 900 B/s"],
      ["Player 3", "1.2 KB · 125 KB/s"],
    ],
    note: "Latest snapshot and mean rate, as JSON before compression.",
    heavy: "",
  });
  assert.match(
    trafficText([player(0, 130_000), player(1, 568_000)]).heavy,
    /^Player 2 gets 568 KB\/s, about 4\.5 Mbit\/s\./,
  );
  assert.equal(trafficText([]).note, "No snapshots in the last 5 seconds.");
  assert.match(trafficText(undefined).note, /^No data\. The host of this project does not report/);
});

test("the room reports the exact bytes of each private snapshot, with bots and a cadence", {
  timeout: 60000,
}, async t => {
  // The view of slot 0 has characters of two and four bytes.
  const words = ["zaunkönig 🐦", "wren", "bot"];
  const game: PrivateGame<number, number, string> = {
    slots: 3,
    tickMs: 5,
    cadence: { every: 3 },
    requireFullRoom: true,
    initial: () => 0,
    accepts: (value): value is number => value === 1,
    view: (state, slot) => (words[slot] ?? "").repeat(state % 7),
    step: state => state + 1,
  };
  const room = createHost(game, {});
  fillSeats(room.server, [() => 1, () => 1, () => 1]);
  assert.equal(canReportTraffic(room.server), true);
  const reported: number[][] = [[], [], []];
  observeSteps(room.server, {
    step() {},
    idle() {},
    failed: (_, error) => assert.fail(String(error)),
    published: (slot, bytes) => void reported[slot]?.push(bytes),
  });
  t.after(() => {
    for (const socket of room.sockets.clients) socket.terminate();
    room.server.close();
  });
  room.server.listen(0, "127.0.0.1");
  await once(room.server, "listening");
  const address = room.server.address();
  assert(address && typeof address === "object");
  const players = [await join(t, address.port), await join(t, address.port)];
  for (const [slot, player] of players.entries()) {
    await player.count(20);
    assert.equal(player.last().slot, slot);
    assert.deepEqual(reported[slot]?.slice(0, 20), player.sizes.slice(0, 20));
  }
  // A bot has no socket, so it gets no snapshot.
  assert.deepEqual(reported[2], []);
});

// The rules are in simwren.ts, because the fixture reloads only that module.
const project = (createHost: string) => `import type { Game } from "simwren";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { defineProject } from "simwren/project";
import { createHost, createRoomHost } from "simwren/server";
const game: Game<{ text: string }, number> = {
  slots: 2,
  tickMs: 20,
  initial: () => ({ text: "é".repeat(100) }),
  accepts: (value): value is number => value === 1,
  step: state => ({ ...state }),
};
const project = defineProject(game, {
  gameId: "traffic",
  rulesRevision: "1",
  bots: [() => null, () => null],
  maxTicks: 1,
  done: () => true,
});
const custom = () => {
  const server = createServer((_req, res) => void res.end("custom"));
  return { server, sockets: new WebSocketServer({ server, path: "/play" }) };
};
// An SDK copy from before the traffic panel has no such mark.
const older: typeof project.createHost = files => {
  const host = createHost(game, files);
  delete (host.server as unknown as Record<symbol, unknown>)[Symbol.for("simwren.dev.reportsTraffic")];
  return host;
};
const view = { ...game, view: () => ({ entities: [{ id: 1 }] }) };
const partial = (files: Parameters<typeof createHost>[1]) => createRoomHost(view, files, { partial: true });
void [custom, older, partial];
export default { ...project, createHost: ${createHost} } as unknown as typeof project;
`;

test("status has the traffic of each connected player, or none for a host that does not report it", {
  timeout: 90000,
}, async t => {
  const { watch, write, until } = await host(t, {}, fixture => {
    skipCompile(fixture);
    fixture.write("simwren.ts", project("project.createHost"));
  });
  const traffic = () => watch.status().simulation.traffic;
  assert.deepEqual(traffic(), []);
  const a = await join(t, watch.port);
  await a.count(5);
  // The number of digits in the tick can change, so compare with the sizes that arrived.
  const [first] = traffic() ?? [];
  assert(first && a.sizes.length >= 5);
  assert.equal(first.slot, 0);
  assert(first.snapshotBytes - Buffer.byteLength("é".repeat(100)) > 50);
  assert(Math.abs(first.snapshotBytes - (a.sizes.at(-1) ?? 0)) <= 2, `${first.snapshotBytes} ${a.sizes}`);
  assert(first.bytesPerSecond > 0);

  const b = await join(t, watch.port);
  await b.count(3);
  assert.deepEqual(
    traffic()?.map(({ slot }) => slot),
    [0, 1],
  );
  a.socket.close();
  await a.closed;
  // The departure starts the rates again, so the row of the first player is gone at once.
  await b.count(b.sizes.length + 3);
  assert.deepEqual(
    traffic()?.map(({ slot }) => slot),
    [1],
  );

  // The last departure clears the rates too, but the last match stays open to the debugger.
  b.socket.close();
  await b.closed;
  while (traffic()?.length) {
    // Without a reset, the rate only fades after five seconds.
    assert(performance.now() - b.at() < 4000, "the rate of the last player stays");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const live = await fetch(`http://127.0.0.1:${watch.port}/simwren-dev/live`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const { ok, ticks } = await live.json();
  assert(ok && ticks > 0);

  let generation = 1;
  for (const name of ["custom", "older", "partial"]) {
    write("simwren.ts", project(name));
    generation++;
    await until(status => status.generation === generation);
    assert.equal(traffic(), undefined, name);
    if (name === "older") await (await join(t, watch.port)).count(3);
    assert.equal(traffic(), undefined, name);
    assert.equal(watch.status().room.ok, true, name);
  }
});
