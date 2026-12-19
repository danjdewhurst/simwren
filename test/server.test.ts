import { createPredictor } from "../src/predict.ts";
import { motion } from "../examples/seed-dash/motion.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { WebSocket } from "ws";
import { game, type Field } from "../examples/seed-dash/game.ts";
import type { Snapshot } from "../src/game.ts";
import { attachRoom } from "../src/server.ts";

type View = Snapshot<Field>;
function until(socket: WebSocket, match: (view: View) => boolean) {
  return new Promise<View>(resolve => {
    function receive(raw: Buffer) {
      const view = JSON.parse(raw.toString()) as View;
      if (match(view)) {
        socket.off("message", receive);
        resolve(view);
      }
    }
    socket.on("message", receive);
  });
}

test("server owns slots, ignores invalid commands and resets on leave", { timeout: 5000 }, async t => {
  const server = createServer();
  const sockets = attachRoom(server, { ...game, tickMs: 10 });
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const connect = () => new WebSocket("ws://127.0.0.1:" + address.port + "/play");
  const a = connect();
  assert.equal((await until(a, () => true)).slot, 0);
  const b = connect();
  assert.equal((await until(b, () => true)).slot, 1);
  assert.equal((await once(connect(), "close"))[0], 4001);

  a.send("bad json");
  a.send(JSON.stringify({ x: 6, y: 4, slot: 1 }));
  const idle = await until(b, v => v.state.tick >= 3);
  assert.deepEqual(idle.state.birds, game.initial().birds);
  a.send(JSON.stringify(idle.state.seed));
  const scored = (v: View) => v.state.birds[0]?.score === 1;
  const [left, right] = await Promise.all([until(a, scored), until(b, scored)]);
  assert.deepEqual(left.state, right.state);
  assert.equal(right.state.birds[1]?.score, 0);
  a.close();
  const solo = await until(b, v => !v.connected[0]);
  assert.deepEqual(solo.state, game.initial());
  assert.equal((await until(connect(), () => true)).slot, 0);
});

for (const phase of ["validation", "step", "snapshot"]) {
  test(`a thrown ${phase} callback stops only its own room`, () => {
    execFileSync(process.execPath, ["test/room-failure.ts", phase], { timeout: 10000, stdio: "pipe" });
  });
}

test("cadence acknowledges skipped steps and closes a congested peer", { timeout: 5000 }, async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const server = createServer();
  const frames: unknown[] = [];
  const sockets = attachRoom(server, { ...game, tickMs: 20, cadence: { every: 2 } }, () => ({
    record(inputs) {
      frames.push(inputs);
    },
    finish() {},
  }));
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const client = new WebSocket("ws://127.0.0.1:" + address.port + "/play");
  const initial = await until(client, () => true);
  const [remote] = sockets.clients;
  assert(remote);
  const predictor = createPredictor({ ...motion, tickMs: 20 });
  predictor.receive(initial, 0);
  const target = { x: 6, y: 4 };
  predictor.input(1, target, 1);
  client.send(JSON.stringify(target));
  await once(remote, "message");
  now = 40;
  const next = await until(client, () => true);
  assert.equal(next.tick, 2);
  assert.equal(next.ack, 1);
  predictor.receive(next, now);
  assert.equal(predictor.stats().pending, 0);
  assert.deepEqual(frames, [
    [target, null],
    [null, null],
  ]);
  Object.defineProperty(remote, "bufferedAmount", { value: 65537 });
  now = 80;
  await once(client, "close");
});
