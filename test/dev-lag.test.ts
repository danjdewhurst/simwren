import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import { Duplex } from "node:stream";
import test, { type TestContext } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { createLag, delayLine, type Lag, maxQueuedBytes } from "../src/devtools/lag.ts";
import type { Game } from "../src/game.ts";
import { attachRoom } from "../src/server.ts";
import { startDev } from "./dev-process.ts";
import { commandHere, linkedFixture as fixture } from "./project-fixture.ts";
import { host, skipCompile } from "./watch-fixture.ts";

/** A clock that moves only with `wait`, and jitter from a list of numbers from 0 to 1. */
function clock(t: TestContext, random: number[] = []) {
  let now = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(performance, "now", () => now);
  t.mock.method(Math, "random", () => random.shift() ?? 0.5);
  return (ms: number) => {
    for (const end = now + ms; now < end; ) {
      now++;
      t.mock.timers.tick(1);
    }
  };
}

test("a delay line keeps the order, whatever the jitter", t => {
  const wait = clock(t, [1, 0, 0.5]);
  const out: string[] = [];
  const line = delayLine<string>({ lag: 100, jitter: 40 }, item => out.push(item) > 0);
  line.push("late");
  wait(10);
  // This one is due at 70 ms, but the first one leaves at 140 ms.
  line.push("early");
  wait(20);
  line.push("middle");
  wait(109);
  assert.deepEqual(out, []);
  wait(1);
  assert.deepEqual(out, ["late", "early", "middle"]);
  wait(1000);
  // An idle line starts again with the full delay.
  line.push("next");
  wait(99);
  assert.equal(out.length, 3);
  wait(1);
  assert.equal(out.length, 4);
});

test("a delay line holds many items with one timer and stops, flushes and waits for its receiver", t => {
  const wait = clock(t);
  const out: number[] = [];
  let full = false;
  const line = delayLine<number>({ lag: 50, jitter: 0 }, item => {
    out.push(item);
    return !full;
  });
  const timers = t.mock.method(globalThis, "setTimeout");
  for (let item = 0; item < 1000; item++) line.push(item);
  assert.equal(timers.mock.callCount(), 1);
  full = true;
  wait(50);
  // The receiver took one item and is full.
  assert.deepEqual([out, line.blocked], [[0], true]);
  wait(500);
  line.push(1000);
  assert.equal(out.length, 1);
  full = false;
  line.resume();
  assert.equal(out.length, 1000);
  wait(50);
  assert.deepEqual(
    out,
    Array.from({ length: 1001 }, (_, item) => item),
  );

  line.push(1001);
  line.stop();
  wait(100);
  assert.equal(out.length, 1001);
  line.push(1002);
  line.flush();
  line.push(1003);
  assert.deepEqual(out.slice(1001), [1002, 1003]);
});

/** Pass each upgrade through a delay to a plain WebSocket server or to a room. */
async function listen(t: TestContext, delay: Lag, game?: Game<number, number>) {
  const inner = createServer();
  const sockets = game ? attachRoom(inner, game) : new WebSocketServer({ server: inner, path: "/play" });
  const lag = createLag(delay);
  const front = createServer();
  front.on("upgrade", (req, socket, head) => void inner.emit("upgrade", req, lag.wrap(socket, head), head));
  front.listen(0, "127.0.0.1");
  await once(front, "listening");
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    inner.emit("close");
    front.close();
  });
  const address = front.address();
  assert(address && typeof address === "object");
  return { sockets, lag, port: address.port };
}

function open(t: TestContext, port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/play`);
  t.after(() => socket.terminate());
  return socket;
}

/** Longer than each test, so a result proves that nothing waited for the queue. */
const endless = { lag: 600_000, jitter: 0 };

test("a round trip takes the delay of both directions, and both keep the order", {
  timeout: 60000,
}, async t => {
  const game: Game<number, number> = {
    slots: 1,
    tickMs: 5,
    initial: () => 0,
    accepts: (value): value is number => typeof value === "number",
    // Any command out of order would leave another sum.
    batch: { limit: 64, select: inputs => inputs.reduce((sum, input) => (sum * 31 + input) % 1_000_003, 0) },
    step: (state, [input]) => (input == null ? state : (state * 31 + input) % 1_000_003),
  };
  const { port, sockets } = await listen(t, { lag: 150, jitter: 50 }, game);
  const received: string[] = [];
  sockets.on("connection", socket => socket.on("message", data => received.push(data.toString())));
  const player = open(t, port);
  const ticks: number[] = [];
  let acknowledged = (_ack: number) => {};
  const done = new Promise<void>(resolve => {
    acknowledged = ack => void (ack === 200 && resolve());
  });
  player.on("message", data => {
    const { tick, ack } = JSON.parse(data.toString());
    ticks.push(tick);
    acknowledged(ack);
  });
  await once(player, "message");
  const started = performance.now();
  for (let input = 1; input <= 200; input++) player.send(String(input));
  await done;
  const elapsed = performance.now() - started;
  // Two directions of at least 100 ms. A busy host only makes it longer.
  assert(elapsed >= 199, String(elapsed));
  assert.deepEqual(
    received,
    Array.from({ length: 200 }, (_, index) => String(index + 1)),
  );
  assert.deepEqual(
    ticks,
    ticks.map((_, index) => index),
  );
});

test("a receiver that stops reading holds back the sender in both directions, and no byte is lost", {
  timeout: 60000,
}, async t => {
  const { port, sockets } = await listen(t, { lag: 20, jitter: 10 });
  const joined = once(sockets, "connection");
  const client = open(t, port);
  await once(client, "open");
  const [server] = (await joined) as [WebSocket];
  const chunk = (index: number) => Buffer.alloc(256 * 1024, index);
  for (const [sender, receiver] of [
    [server, client],
    [client, server],
  ] as const) {
    const got: Buffer[] = [];
    receiver.on("message", data => got.push(data as Buffer));
    receiver.pause();
    let sent = 0;
    // The system buffers take some megabytes. After that the sender must see its own bytes wait.
    for (let held = 0; held < 20; held = sender.bufferedAmount > 1024 * 1024 ? held + 1 : 0) {
      if (held === 0) sender.send(chunk(sent++));
      assert(sent < 1000, "the sender never waits");
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    receiver.resume();
    while (got.length < sent) await once(receiver, "message", { signal: t.signal });
    assert(got.every((data, index) => data.equals(chunk(index))));
    // A drained sender starts again.
    while (sender.bufferedAmount > 0) await new Promise(resolve => setTimeout(resolve, 5));
    receiver.removeAllListeners("message");
  }
});

/** The host end of a connection. The test plays the client. */
function plain() {
  const written: Buffer[] = [];
  let read: (() => void) | undefined;
  let reads = true;
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) {
      written.push(chunk);
      if (reads) done();
      else read = done;
    },
  });
  return {
    socket,
    written,
    /** Stop or start the client that reads. */
    reads(next: boolean) {
      reads = next;
      if (next) read?.();
    },
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
/** One binary frame of a client. The mask is zero. */
function clientFrame(payload: Buffer) {
  const head = Buffer.alloc(14);
  head.set([0x82, 0xff]);
  head.writeBigUInt64BE(BigInt(payload.length), 2);
  return Buffer.concat([head, payload]);
}
const mebibyte = 1024 * 1024;

test("a full queue to the player holds the host back until bytes leave", async t => {
  const wait = clock(t);
  const { socket, written } = plain();
  const link = createLag({ lag: 100, jitter: 0 }).wrap(socket);
  t.after(() => link.destroy());
  let done = 0;
  const send = async (index: number) => {
    link.write(Buffer.alloc(mebibyte, index), () => done++);
    await settle();
  };
  for (let index = 0; index < maxQueuedBytes / mebibyte - 1; index++) await send(index);
  // Bytes on the way count as sent.
  assert.deepEqual([done, link.writableLength], [15, 0]);
  wait(50);
  await send(15);
  await send(16);
  assert.deepEqual([done, link.writableLength], [15, 2 * mebibyte]);
  wait(50);
  await settle();
  // The first bytes left, so both writes have room again.
  assert.deepEqual([written.length, done, link.writableLength], [15, 17, 0]);
  wait(100);
  await settle();
  assert.deepEqual(
    written.map(chunk => chunk[0]),
    Array.from({ length: 17 }, (_, index) => index),
  );
});

test("a full queue from the player stops the reads until bytes leave", async t => {
  const wait = clock(t);
  const { socket } = plain();
  const link = createLag({ lag: 100, jitter: 0 }).wrap(socket);
  t.after(() => link.destroy());
  let got = 0;
  link.on("data", (chunk: Buffer) => {
    got += chunk.length;
  });
  const frame = clientFrame(Buffer.alloc(mebibyte));
  for (let index = 0; index < 15; index++) socket.push(frame);
  await settle();
  assert.equal(socket.isPaused(), false);
  wait(50);
  socket.push(frame);
  await settle();
  assert.deepEqual([got, socket.isPaused()], [0, true]);
  // These bytes stay with the sender.
  socket.push(frame);
  await settle();
  assert.equal(socket.readableLength, frame.length);
  wait(50);
  await settle();
  assert.deepEqual([got, socket.isPaused(), socket.readableLength], [15 * frame.length, false, 0]);
  wait(100);
  await settle();
  assert.equal(got, 17 * frame.length);
});

test("the close frame of a client ends the delay, and earlier messages keep their order", async t => {
  clock(t);
  const close = Buffer.from([0x88, 0x82, 0, 0, 0, 0, 0x03, 0xe8]);
  const texts = [Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x61]), clientFrame(close)];
  // A message of 200 bytes has a length of two bytes. Its content looks like a close frame.
  texts.push(Buffer.concat([Buffer.from([0x82, 0xfe, 0, 200, 0, 0, 0, 0]), Buffer.alloc(200, 0x88)]));
  const all = Buffer.concat([...texts, close]);
  for (const size of [1, 7, all.length]) {
    const { socket, written } = plain();
    // The first bytes can come with the upgrade request. The room gets them from there.
    const link = createLag(endless).wrap(socket, all.subarray(0, 2));
    t.after(() => link.destroy());
    const got = [all.subarray(0, 2)];
    link.on("data", chunk => got.push(chunk));
    link.write("on its way");
    const before = Buffer.concat(texts);
    for (let at = 2; at < before.length; at += size) socket.push(before.subarray(at, at + size));
    await settle();
    assert.deepEqual([got.length, written.length], [1, 0]);
    for (let at = 0; at < close.length; at += size) socket.push(close.subarray(at, at + size));
    await settle();
    assert.deepEqual(Buffer.concat(got), all);
    assert.equal(written.toString(), "on its way");
    // The answer to the close has no delay.
    link.write("bye");
    await settle();
    assert.equal(written.at(-1)?.toString(), "bye");
  }
});

test("a player who closes and connects again at once gets the seat", { timeout: 30000 }, async t => {
  const game: Game<number, number> = {
    slots: 1,
    tickMs: 20,
    initial: () => 0,
    accepts: (value): value is number => value === 1,
    step: state => state + 1,
  };
  const wait = clock(t);
  const { port, sockets } = await listen(t, { lag: 2000, jitter: 0 }, game);
  /** Join while time passes, because the answer to the upgrade has the delay. */
  async function join() {
    const player = open(t, port);
    let joined = false;
    player.once("message", () => (joined = true));
    while (!joined) {
      wait(100);
      await settle();
    }
    return player;
  }
  let player = await join();
  for (let round = 0; round < 2; round++) {
    // The clock stands still, so a close that waits for the delay never arrives.
    player.close();
    await once(player, "close", { signal: t.signal });
    while (sockets.clients.size) await settle();
    player = await join();
  }
});

test("a close code passes in both directions", { timeout: 60000 }, async t => {
  const { port, sockets } = await listen(t, { lag: 20, jitter: 0 });
  for (const closer of ["client", "server"]) {
    const joined = once(sockets, "connection");
    const client = open(t, port);
    await once(client, "open");
    const [server] = (await joined) as [WebSocket];
    const closed = Promise.all([once(client, "close"), once(server, "close")]);
    server.send("last");
    (closer === "client" ? client : server).close(4007, "done");
    for (const [code, reason] of await closed)
      assert.deepEqual([code, reason.toString()], [4007, "done"], closer);
  }
});

for (const how of ["end", "destroy", "resetAndDestroy"] as const)
  test(`a client that is gone frees its seat without a wait, ${how}`, { timeout: 30000 }, async t => {
    const { port, sockets } = await listen(t, endless);
    const joined = once(sockets, "connection");
    const client = connect(port, "127.0.0.1");
    client.on("error", () => {});
    client.write(
      "GET /play HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n" +
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
    );
    const [server] = (await joined) as [WebSocket];
    server.on("error", () => {});
    const closed = once(server, "close");
    server.send("on its way");
    if (how === "end") {
      // A page that closes sends its last messages first. They still arrive in order.
      const message = once(server, "message");
      client.end(Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0x68, 0x69, 0x88, 0x82, 0, 0, 0, 0, 0x03, 0xe9]));
      assert.equal((await message)[0].toString(), "hi");
      assert.equal((await closed)[0], 1001);
    } else {
      client[how]();
      assert.equal((await closed)[0], 1006);
    }
    assert.equal(sockets.clients.size, 0);
  });

test("the end of a room delivers its queue and the close at once", { timeout: 30000 }, async t => {
  const { port, sockets, lag } = await listen(t, endless);
  const joined = once(sockets, "connection");
  const client = open(t, port);
  const got: string[] = [];
  client.on("message", data => got.push(data.toString()));
  const closed = once(client, "close");
  const [server] = (await joined) as [WebSocket];
  for (let index = 0; index < 500; index++) server.send(String(index));
  lag.end();
  server.close(1012, "Reloading");
  assert.equal((await closed)[0], 1012);
  assert.deepEqual(
    got,
    Array.from({ length: 500 }, (_, index) => String(index)),
  );
  // A connection that arrives during the end has no delay.
  await once(open(t, port), "open");
});

// The rules are in simwren.ts, because the fixture reloads only that module.
const project = (revision: string) => `import type { Game } from "simwren";
import { defineProject } from "simwren/project";
import { createHost } from "simwren/server";
const game: Game<number, number> = {
  slots: 2,
  tickMs: 20,
  initial: () => 0,
  accepts: (value): value is number => value === 1,
  step: state => state + 1,
};
const project = defineProject(game, {
  gameId: "lag",
  rulesRevision: "${revision}",
  bots: [() => null, () => null],
  maxTicks: 1,
  done: () => true,
});
const seen = ((globalThis as { lagTest?: boolean[] }).lagTest ??= []);
export default {
  ...project,
  createHost(files: Parameters<typeof createHost>[1]) {
    const host = createHost(game, files);
    host.server.prependListener("upgrade", (req, socket) => void seen.push(req.socket === socket));
    return host;
  },
} as typeof project;
`;

const prepare: Parameters<typeof host>[2] = fixture => {
  skipCompile(fixture);
  fixture.write("simwren.ts", project("1"));
};
const direct = () => (globalThis as { lagTest?: boolean[] }).lagTest ?? [];

for (const lag of [undefined, { lag: 0, jitter: 0 }])
  test(`without a delay, the room gets the plain socket, --lag ${lag?.lag}`, { timeout: 60000 }, async t => {
    const { watch } = await host(t, { lag }, prepare);
    direct().length = 0;
    await once(open(t, watch.port), "message");
    assert.deepEqual(direct(), [true]);
    assert.equal(watch.status().lag, lag?.lag);
  });

test("dev reloads, keeps the seats and stops without a wait for the delayed messages", {
  timeout: 90000,
}, async t => {
  const { watch, write, until } = await host(t, { lag: { lag: 1200, jitter: 100 } }, prepare);
  assert.deepEqual([watch.status().lag, watch.status().jitter], [1200, 100]);
  const join = async (key: string) => {
    const socket = new WebSocket(`ws://127.0.0.1:${watch.port}/play?simwren-tab=${key}`);
    t.after(() => socket.terminate());
    const closed = once(socket, "close");
    const [data] = await once(socket, "message", { signal: t.signal });
    return { closed, slot: JSON.parse(data.toString()).slot as number };
  };
  direct().length = 0;
  const started = performance.now();
  const page = await fetch(`http://127.0.0.1:${watch.port}/`);
  assert.equal(page.status, 200);
  const [a, b] = [await join("a"), await join("b")];
  // The answer to each upgrade waits. The delay is 1100 ms at least.
  assert(performance.now() - started >= 2199);
  assert.deepEqual([a.slot, b.slot, direct()], [0, 1, [false, false]]);
  write("simwren.ts", project("2"));
  await until(({ generation }) => generation === 2);
  // The host forces a disconnect after one second, before a delayed close can arrive. A close with the right code did
  // not wait for the delay.
  assert.deepEqual([(await a.closed)[0], (await b.closed)[0]], [1012, 1012]);
  // The new room has a delay again, and the tabs keep their players.
  const [second, first] = await Promise.all([join("b"), join("a")]);
  assert.deepEqual([first.slot, second.slot], [0, 1]);
  assert.deepEqual(direct(), [false, false, false, false]);
  await watch.close();
  assert.deepEqual([(await first.closed)[0], (await second.closed)[0]], [1001, 1001]);
});

test("dev checks --lag and --jitter and repeats them in the ready JSON", { timeout: 60000 }, async t => {
  assert.match((await commandHere(["dev", "--help"])).help, /--lag MS\] \[--jitter MS/);
  for (const [flags, reason] of [
    [["--lag", "2001"], "Invalid --lag."],
    [["--lag=-1"], "Invalid --lag."],
    [["--lag", "1.5"], "Invalid --lag."],
    [["--lag", "100", "--jitter", "x"], "Invalid --jitter."],
    [["--lag", "100", "--jitter", "101"], "--jitter is longer than --lag."],
    [["--jitter", "1"], "--jitter is longer than --lag."],
  ] as const) {
    const result = await commandHere(["dev", ...flags], 2);
    assert.deepEqual([result.code, result.reason], ["usage", reason]);
  }
  const { cwd, bin } = fixture(t);
  const { child, exited, until } = await startDev(t, cwd, bin, ["--lag", "100", "--jitter=40"], {
    lag: 100,
    jitter: 40,
  });
  try {
    const { lag, jitter } = await until();
    assert.deepEqual([lag, jitter], [100, 40]);
  } finally {
    child.kill("SIGTERM");
    assert.deepEqual(await exited, [0, null]);
  }
});
