import assert from "node:assert/strict";
import { once } from "node:events";
import { describe, test } from "node:test";
import { WebSocketServer } from "ws";
import { syntheticMs, syntheticProbe } from "./synthetic.mjs";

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
  await syntheticProbe("orbit", room.address().port);
}

async function chord(t, mode) {
  const room = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/play" });
  t.after(() => {
    for (const socket of room.clients) socket.terminate();
    room.close();
  });
  await once(room, "listening");
  let mine = null;
  let round = 1;
  let locked = false;
  function publish() {
    [...room.clients].forEach((peer, slot) => {
      const frame = { state: { mine: slot ? null : mine, round, scores: [round - 1, 0] } };
      if (mode === "public") frame.state.options = ["low", "mid", "high"];
      if (mode === "public") frame.palette = { low: { color: "blue" } };
      if (slot && mode === "leak" && mine) frame.secret = mine;
      if (slot && mode === "key" && mine) frame[mine] = true;
      peer.send(JSON.stringify(frame));
    });
  }
  room.on("connection", socket => {
    const slot = room.clients.size - 1;
    if (slot && mode === "late") {
      [...room.clients][0].send(JSON.stringify({ state: { scores: [1, 0], mine: null } }));
    }
    publish();
    socket.on("message", data => {
      if (room.clients.size < 2) return;
      const move = JSON.parse(data.toString());
      if (move.round !== round) {
        if (mode === "close") socket.close();
        if (mode === "slow")
          setTimeout(() => {
            mine = move.note;
            publish();
          }, syntheticMs(500));
        return;
      }
      if (slot) {
        round++;
        mine = null;
      } else if (!mine || (mode === "unlock" && !locked)) {
        mine = move.note;
        locked = true;
        setTimeout(() => {
          locked = false;
        }, syntheticMs(40));
      }
      publish();
    });
  });
  await syntheticProbe("chord", room.address().port);
}

describe("socket probes", { concurrency: true }, () => {
  test("the solo probe requires a successful command after the second player joins", async t => {
    await Promise.all([
      run(t, "valid"),
      assert.rejects(run(t, "solo"), { code: "ERR_ASSERTION" }),
      assert.rejects(run(t, "ignore"), /expected state not observed/),
    ]);
  });

  test("the private probe checks the complete frame and a later valid move", async t => {
    await Promise.all([
      chord(t, "public"),
      assert.rejects(chord(t, "leak"), /unrevealed choice/),
      assert.rejects(chord(t, "key"), /unrevealed choice/),
      assert.rejects(chord(t, "unlock"), { actual: "mid", expected: "low" }),
      assert.rejects(chord(t, "late"), { actual: [1, 0], expected: [0, 0] }),
      assert.rejects(chord(t, "close"), /unexpected disconnect/),
      assert.rejects(chord(t, "slow"), { actual: "low", expected: null }),
    ]);
  });

  test("a legal move after a rejected climb must update both scores", async t => {
    const room = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/play" });
    t.after(() => {
      for (const socket of room.clients) socket.terminate();
      room.close();
    });
    await once(room, "listening");
    let altitude = 0;
    let turn = 0;
    const frame = () => JSON.stringify({ state: { scores: [altitude, Math.min(4, altitude)] } });
    room.on("connection", socket => {
      const slot = room.clients.size - 1;
      socket.send(frame());
      socket.on("message", data => {
        const { add } = JSON.parse(data.toString());
        if (room.clients.size < 2 || slot !== turn || add !== (altitude < 4 ? 2 : 1)) return;
        altitude += add;
        turn = 1 - turn;
        for (const peer of room.clients) peer.send(frame());
      });
    });
    await assert.rejects(syntheticProbe("lift", room.address().port), /expected state not observed/);
    assert.equal(altitude, 5);
  });
});
