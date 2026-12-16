import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { WebSocketServer } from "ws";
import { probe } from "./scenarios.mjs";

async function run(t, mode) {
  const room = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/play" });
  t.after(() => {
    for (const socket of room.clients) socket.terminate();
    room.close();
  });
  await once(room, "listening");
  const frame = points => JSON.stringify({ state: { scores: [points, 0], positions: [0, 5] } });
  room.on("connection", socket => {
    socket.send(frame(0));
    socket.on("message", data => {
      assert.deepEqual(JSON.parse(data.toString()), { dir: 1 });
      if (mode === "ignore" || (mode === "valid" && room.clients.size < 2)) return;
      for (const peer of room.clients) peer.send(frame(1));
    });
  });
  await probe("orbit", room.address().port);
}

test("the solo probe requires a successful command after the second player joins", async t => {
  await run(t, "valid");
  await assert.rejects(run(t, "solo"), { code: "ERR_ASSERTION" });
  await assert.rejects(run(t, "ignore"), /expected state not observed/);
});
