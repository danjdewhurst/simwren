import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { WebSocketServer } from "ws";
import { checkTramStops } from "../effort/scenarios.mjs";
import { syntheticProbe } from "../effort/synthetic.mjs";

test("tram points must come at the specified markets on each screen", () => {
  checkTramStops(["2", "6"]);
  assert.throws(() => checkTramStops(["1", "6"]), /active markets/);
  assert.throws(() => checkTramStops(["2", "7"]), /active markets/);
});

async function exercise(t, kind, defect) {
  const room = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/play" });
  t.after(() => {
    for (const socket of room.clients) socket.terminate();
    room.close();
  });
  await once(room, "listening");
  let scores = [0, 0], pending = null, round = 1, step = 0;
  function publish() {
    [...room.clients].forEach((peer, slot) => {
      const state = { scores, round, mine: slot ? null : pending, positions: [0, 8] };
      const leak = defect === "private" || (round === 2 && defect === "second");
      const extra = leak && slot ? pending : null;
      peer.send(JSON.stringify({ state, extra }));
    });
  }
  room.on("connection", socket => {
    publish();
    const slot = room.clients.size - 1;
    socket.on("message", data => {
      const command = JSON.parse(data);
      if (room.clients.size < 2 && defect !== "solo") return;
      if (kind === "tram" && command.dir === 1) scores = [1, 0];
      if (kind === "seal" && command.round === round) {
        if (!slot && !pending) pending = command.seal;
        if (slot && pending) {
          if (defect === "split") {
            const state = { scores, round, mine: null, last: [pending, command.seal] };
            socket.send(JSON.stringify({ state }));
          }
          if (round === 1 && defect === "late") {
            socket.send(JSON.stringify({ state: { scores, round, mine: null }, extra: pending }));
          }
          assert.equal([pending, command.seal].join("/"), round === 1 ? "oak/ash" : "elm/oak");
          scores = [round++, 0];
          pending = null;
        }
      }
      if (kind === "kiln" && slot === step % 2 && command.heat === [2, 2, 1, 1, 1][step]) {
        step++;
        const heat = scores[0] + command.heat;
        scores = [heat, defect === "final" && heat === 7 ? 6 : heat];
      }
      publish();
    });
  });
  await syntheticProbe(kind, room.address().port);
}

test("new socket controls reject solo points, a private seal leak and a missing final point", async t => {
  await Promise.all([
    ...["tram", "seal", "kiln"].map(kind => exercise(t, kind)),
    exercise(t, "seal", "split"),
    assert.rejects(exercise(t, "tram", "solo"), {code: "ERR_ASSERTION"}),
    ...["private", "late", "second"].map(mode =>
      assert.rejects(exercise(t, "seal", mode), /unrevealed choice/, mode),
    ),
    assert.rejects(exercise(t, "kiln", "final"), /expected state not observed/),
  ]);
});
