import { WebSocket } from "ws";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, get } from "node:http";
import type { Socket } from "node:net";
import test from "node:test";
import { client, listen, play } from "../examples/spectators/demo.ts";
import { attachSpectators } from "../src/spectators.ts";
import { threadPeer } from "./room-peer.ts";

/** A raw client, so a test decides which frames it sends and answers. */
const upgrade = {
  Connection: "Upgrade",
  Upgrade: "websocket",
  "Sec-WebSocket-Version": "13",
  "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
};

test("a mid-match spectator follows player two without changing either player's result", {
  timeout: 10000,
}, async () => {
  const baseline = await play(false);
  const { results, highlight } = await play(true);
  assert.deepEqual(results, baseline.results);
  assert.deepEqual(results[0]?.scores, [2, 3]);
  assert(highlight);
  const { event, replay, clip } = highlight;
  assert.equal(highlight.live.camera, 1);
  assert.equal(event.camera, 1);
  assert(event.view.last);
  assert.deepEqual(replay, { ...event, type: "replay" });
  assert.equal(clip.frames.length, 2);
  assert.equal(clip.frames[0]?.view.last, null);
  assert.equal(event.view.last.round, 1);
  assert.deepEqual(clip.frames[1], { tick: event.tick, camera: 1, view: event.view });
  assert.doesNotMatch(JSON.stringify(highlight), /hand|seed|pending|actions|dealId/);
});

test("admission, commands, replay and highlights share one delayed camera policy", {
  timeout: 5000,
}, async t => {
  const server = createServer();
  const url = (await listen(server)) + "/watch";
  const clients: ReturnType<typeof client>[] = [];
  function join(token = "guest") {
    const viewer = client(url, token);
    clients.push(viewer);
    return viewer;
  }
  t.after(() => {
    for (const viewer of clients) viewer.socket.terminate();
    server.close();
  });
  const state = { score: 0, secret: "hidden" };
  const capture = attachSpectators<typeof state>(server, {
    limit: 1,
    cameras: 2,
    history: 3,
    delayTicks: 1,
    admit: req => (req.headers.authorization === "guest" ? [1] : null),
    project: (copy, camera) => {
      if (copy.score === 99) throw new Error(copy.secret);
      return camera === 1 ? copy.score++ : copy.secret;
    },
  });
  const match = capture(state);
  assert.equal(state.score, 0);
  const denied = async (viewer: ReturnType<typeof client>) => {
    const closed = once(viewer.socket, "close");
    viewer.socket.on("message", () => assert.fail("unauthorized frame"));
    assert.equal((await closed)[0], 1008);
  };
  await denied(join("invalid"));
  const viewer = join();
  assert.deepEqual(await viewer.read(), { type: "waiting" });
  await denied(join());
  for (let score = 1; score <= 3; score++) {
    match.record(["private"], { ...state, score });
    assert.deepEqual(await viewer.read(), { type: "live", tick: score - 1, camera: 1, view: score - 1 });
  }
  match.finish();
  for (const command of [
    { type: "seek", tick: 0 },
    { type: "seek", tick: 3 },
    { type: "highlight", from: 1, to: 3 },
    { type: "highlight", from: 0, to: 1 },
  ]) {
    viewer.send(command);
    assert.deepEqual(await viewer.read(), { type: "unavailable" });
  }
  viewer.send({ type: "seek", tick: 1 });
  assert.deepEqual(await viewer.read(), { type: "replay", tick: 1, camera: 1, view: 1 });
  viewer.send({ type: "highlight", from: 1, to: 2 });
  assert.deepEqual(await viewer.read(), {
    type: "highlight",
    version: 1,
    frames: [
      { tick: 1, camera: 1, view: 1 },
      { tick: 2, camera: 1, view: 2 },
    ],
  });
  viewer.send({ type: "live", camera: 0 });
  await denied(viewer);
  const attacker = join();
  assert.equal((await attacker.read()).tick, 2);
  attacker.send({ card: 1, round: 1, dealId: "x" });
  await denied(attacker);
  const next = join();
  assert.equal((await next.read()).tick, 2);
  const closed = once(next.socket, "close");
  const fresh = capture(state);
  assert.equal((await closed)[0], 1000);
  const late = join();
  assert.deepEqual(await late.read(), { type: "waiting" });
  const failed = once(late.socket, "close");
  assert.throws(() => fresh.record([], { ...state, score: 99 }), /^Error: Spectator capture failed/);
  await failed;
  await denied(join());
});

test("reject unsafe delay and capacity settings before attaching sockets", () => {
  for (const changes of [
    { heartbeatMs: 0 },
    { heartbeatMs: 2147483648 },
    { delayTicks: 2 },
    { delayTicks: -1 },
    { limit: 0.5 },
    { cameras: 0 },
  ]) {
    assert.throws(
      () =>
        attachSpectators(createServer(), {
          limit: 1,
          cameras: 1,
          history: 2,
          admit: () => null,
          project: () => null,
          ...changes,
        }),
      RangeError,
    );
  }
});

test("bound camera payloads, aggregate highlights and repeated requests", { timeout: 5000 }, async t => {
  const server = createServer();
  const url = (await listen(server)) + "/watch";
  const capture = attachSpectators<string>(server, {
    limit: 1,
    cameras: 1,
    history: 20,
    admit: () => [0],
    project: state => state,
  });
  const data = "x".repeat(65534);
  const match = capture(data);
  for (let i = 1; i < 20; i++) match.record([], data);
  const viewer = client(url);
  t.after(() => {
    viewer.socket.terminate();
    server.close();
  });
  assert.equal((await viewer.read()).tick, 19);
  viewer.send({ type: "highlight", from: 0, to: 19 });
  assert.deepEqual(await viewer.read(), { type: "unavailable" });
  const closed = once(viewer.socket, "close");
  for (let i = 0; i < 32; i++) viewer.send({ type: "seek", tick: -1 });
  assert.equal((await closed)[0], 1008);
  assert.throws(() => capture(data + "x"), /64 KiB/);
});

async function until(ready: () => unknown) {
  for (const limit = Date.now() + 5000; !ready(); await new Promise(resolve => setImmediate(resolve)))
    assert(Date.now() < limit, "timed out");
}

for (const token of ["denied", "guest"])
  test(`a viewer that ignores its close and keeps sending is dropped: ${token}`, {
    timeout: 5000,
  }, async t => {
    const server = createServer();
    const url = (await listen(server)).replace("ws:", "http:") + "/watch";
    const capture = attachSpectators<number>(server, {
      limit: 1,
      cameras: 1,
      history: 1,
      admit: req => (req.headers.authorization === "guest" ? [0] : null),
      project: state => state,
    });
    t.after(() => {
      capture.close();
      server.close();
    });
    capture(1);
    const [, socket] = await once(get(url, { headers: { ...upgrade, authorization: token } }), "upgrade");
    // Without this limit the server would read on until its close timeout of 30 seconds.
    const closed = new Promise(resolve => socket.once("close", resolve));
    // The drop can reach this side as a reset.
    socket.on("error", () => {});
    socket.resume();
    socket.write(Buffer.concat(Array(30000).fill(Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x30]))));
    await closed;
  });

test("viewers of one camera share one live message for each tick", { timeout: 5000 }, async t => {
  const server = createServer();
  const url = (await listen(server)) + "/watch";
  const capture = attachSpectators<object>(server, {
    limit: 4,
    cameras: 2,
    history: 3,
    delayTicks: 1,
    admit: req => [Number(req.headers.authorization)],
    project: (state, camera) => ({ ...state, camera }),
  });
  const match = capture({ at: 0 });
  const viewers = ["0", "0", "0", "1"].map(camera => client(url, camera));
  t.after(() => {
    for (const { socket } of viewers) socket.terminate();
    capture.close();
    server.close();
  });
  for (const viewer of viewers) assert.deepEqual(await viewer.read(), { type: "waiting" });
  const write = t.mock.method(JSON, "stringify");
  const parse = t.mock.method(JSON, "parse");
  match.record([], { at: 1 });
  // The cost per viewer must not grow with the size of the view.
  assert.deepEqual([write.mock.callCount(), parse.mock.callCount()], [2, 0]);
  write.mock.restore();
  parse.mock.restore();
  for (const [index, viewer] of viewers.entries()) {
    const camera = index === 3 ? 1 : 0;
    assert.deepEqual(await viewer.read(), { type: "live", tick: 0, camera, view: { at: 0, camera } });
  }
});

test("a live viewer on a slow link gets a large highlight and then the latest frame", {
  timeout: 10000,
}, async t => {
  const server = createServer();
  // Hold back the socket write of the clip, because loopback would take it at once.
  let link: Socket | undefined;
  const stalled: (() => void)[] = [];
  server.on("connection", (socket: Socket) => {
    link = socket;
    const write = socket._write.bind(socket);
    socket._writev = undefined;
    socket._write = (chunk, encoding, done) => {
      if (chunk.length < 100_000) return write(chunk, encoding, done);
      stalled.push(() => write(chunk, encoding, done));
    };
  });
  const url = (await listen(server)) + "/watch";
  const capture = attachSpectators<string>(server, {
    limit: 1,
    cameras: 1,
    history: 200,
    admit: () => [0],
    project: text => text,
  });
  const viewer = client(url, "guest");
  t.after(() => {
    viewer.socket.terminate();
    capture.close();
    server.close();
  });
  const view = "x".repeat(4096);
  const match = capture(view);
  for (let at = 1; at < 100; at++) match.record([], view);
  assert.equal((await viewer.read()).tick, 99);

  viewer.send({ type: "highlight", from: 0, to: 99 });
  await until(() => stalled.length);
  // The feed goes on while the clip is on its way. Another request in this time gets a short answer.
  const queued = link?.writableLength ?? 0;
  viewer.send({ type: "seek", tick: 5 });
  await until(() => (link?.writableLength ?? 0) > queued);
  for (let at = 100; at < 130; at++) match.record([], view);
  stalled.shift()?.();
  const clip = await viewer.read();
  assert.equal(clip.type, "highlight");
  assert.equal(clip.frames.length, 100);
  assert.deepEqual(await viewer.read(), { type: "unavailable" });
  // The viewer skips the frames that it missed and stays live.
  const latest = await viewer.read();
  assert.deepEqual([latest.type, latest.tick], ["live", 129]);
  match.record([], view);
  assert.equal((await viewer.read()).tick, 130);

  // A small clip does not repeat a live frame. Its end does not end a large clip that starts right after it.
  viewer.send({ type: "highlight", from: 129, to: 130 });
  viewer.send({ type: "highlight", from: 0, to: 99 });
  assert.equal((await viewer.read()).frames.length, 2);
  await until(() => stalled.length);
  for (let at = 131; at < 140; at++) match.record([], view);
  stalled.shift()?.();
  assert.equal((await viewer.read()).frames.length, 100);
  assert.equal((await viewer.read()).tick, 139);
});

test("a viewer that keeps asking behind a stuck highlight is closed", { timeout: 10000 }, async t => {
  const server = createServer();
  server.on("connection", (socket: Socket) => {
    const write = socket._write.bind(socket);
    socket._writev = undefined;
    // The write of the clip never ends.
    socket._write = (chunk, encoding, done) => {
      if (chunk.length < 100_000) write(chunk, encoding, done);
    };
  });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const url = (await listen(server)) + "/watch";
  const capture = attachSpectators<string>(server, {
    limit: 1,
    cameras: 1,
    history: 200,
    admit: () => [0],
    project: text => text,
  });
  const viewer = client(url, "guest");
  t.after(() => {
    viewer.socket.terminate();
    capture.close();
    server.close();
  });
  const match = capture("x".repeat(4096));
  for (let at = 1; at < 100; at++) match.record([], "x".repeat(4096));
  await viewer.read();
  // Each clock read opens a new request window, so only the queued answers can close the socket.
  t.mock.method(performance, "now", () => (now += 1000));
  const closed = once(viewer.socket, "close");
  viewer.send({ type: "highlight", from: 0, to: 99 });
  // Each answer takes 24 bytes and its frame header. The allowance behind a clip is 64 KiB.
  for (let i = 0; i < 4000; i++) viewer.send({ type: "seek", tick: 5 });
  assert.equal((await closed)[0], 1006);
});

test("bind errors reach the HTTP host and shutdown releases paused viewers", { timeout: 5000 }, async t => {
  const server = createServer();
  const url = await listen(server);
  const options = { limit: 1, cameras: 1, history: 3, admit: () => [0], project: () => 1 };
  const busy = createServer();
  const failed = attachSpectators(busy, options);
  const error = once(busy, "error");
  busy.listen(Number(new URL(url).port), "127.0.0.1");
  assert.equal((await error)[0].code, "EADDRINUSE");
  failed.close();
  const feed = attachSpectators(server, options);
  t.after(() => {
    feed.close();
    server.close();
  });
  const match = feed(1);
  const viewer = client(url + "/watch");
  await viewer.read();
  viewer.send({ type: "seek", tick: 0 });
  assert.equal((await viewer.read()).type, "replay");
  const closed = once(viewer.socket, "close");
  feed.close();
  feed.close();
  match.record([], 2);
  await closed;
});

test("a paused spectator without pong releases the final slot", { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const server = createServer();
  const url = (await listen(server)) + "/watch";
  const feed = attachSpectators(server, {
    limit: 1,
    cameras: 1,
    history: 3,
    heartbeatMs: 150,
    admit: () => [0],
    project: () => 1,
  });
  t.after(() => {
    feed.close();
    server.close();
  });
  feed(1).finish();
  const lost = new WebSocket(url, { autoPong: false });
  const closed = once(lost, "close");
  await once(lost, "message");
  lost.send(JSON.stringify({ type: "seek", tick: 0 }));
  const pinged = once(lost, "ping");
  t.mock.timers.tick(150);
  await pinged;
  assert.equal(lost.readyState, WebSocket.OPEN);
  t.mock.timers.tick(150);
  await closed;
  const replacement = client(url);
  assert.equal((await replacement.read()).tick, 0);
  for (let i = 0; i < 2; i++) {
    const pinged = once(replacement.socket, "ping");
    t.mock.timers.tick(150);
    await pinged;
    // The host reads the pong before it answers this ping.
    replacement.socket.ping();
    await once(replacement.socket, "pong");
  }
  replacement.send({ type: "seek", tick: 0 });
  assert.equal((await replacement.read()).type, "replay");
  replacement.socket.terminate();
});

test("a stalled host reads a late pong before its heartbeat drops a spectator", {
  timeout: 5000,
}, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const server = createServer();
  const url = (await listen(server)) + "/watch";
  const feed = attachSpectators(server, {
    limit: 1,
    cameras: 1,
    history: 3,
    heartbeatMs: 1000,
    admit: () => [0],
    project: () => 1,
  });
  t.after(() => {
    feed.close();
    server.close();
  });
  const ping = t.mock.method(WebSocket.prototype, "ping");
  feed(1).finish();
  const viewer = threadPeer(t, url);
  await viewer.first;
  t.mock.timers.tick(1000);
  const socket: unknown = ping.mock.calls[0]?.this;
  assert(socket instanceof WebSocket);
  const answered = once(socket, "pong");
  const lost = once(socket, "close").then(() => assert.fail("The host dropped a responsive spectator."));
  // Stall after the socket reads of this turn. The next heartbeat is then due before the pong is read.
  setImmediate(() => {
    viewer.stall();
    t.mock.timers.tick(1000);
  });
  await Promise.race([answered, lost]);
  assert.equal(socket.readyState, WebSocket.OPEN);
});

test("cap incomplete denial handshakes before upgrade", { timeout: 5000 }, async t => {
  const server = createServer();
  const url = (await listen(server)).replace("ws:", "http:") + "/watch";
  const feed = attachSpectators(server, {
    limit: 0,
    cameras: 1,
    history: 1,
    admit: () => null,
    project: () => null,
  });
  t.after(() => {
    feed.close();
    server.close();
  });
  for (let i = 0; i <= 8; i++) {
    const request = get(url, { headers: upgrade });
    if (i === 8) {
      const [response] = await once(request, "response");
      assert.equal(response.statusCode, 401);
      response.resume();
    } else {
      const [, socket] = await once(request, "upgrade");
      socket.pause();
      t.after(() => {
        socket.destroy();
      });
    }
  }
});
