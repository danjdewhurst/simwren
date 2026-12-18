import { WebSocket } from "ws";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, get } from "node:http";
import test from "node:test";
import { client, listen, play } from "../examples/spectators/demo.ts";
import { attachSpectators } from "../src/spectators.ts";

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
  await closed;
  const replacement = client(url);
  assert.equal((await replacement.read()).tick, 0);
  await once(replacement.socket, "ping");
  await once(replacement.socket, "ping");
  replacement.send({ type: "seek", tick: 0 });
  assert.equal((await replacement.read()).type, "replay");
  replacement.socket.terminate();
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
    const request = get(url, {
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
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
