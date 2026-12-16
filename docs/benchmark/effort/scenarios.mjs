import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

export async function scenario(kind, a, b, scores, expectText, expectPair) {
  const pair = [a, b];
  const press = async (p, id) => {
    const button = p.getByTestId(id);
    if (p === b) await button.tap();
    else await button.click();
  };
  if (kind === "orbit") {
    await expectPair(pair, "pos0", "0");
    await expectPair(pair, "pos1", "5");
    await press(a, "forward");
    await expectPair(pair, "pos0", "1");
    await scores(pair, 1, 0);
    await press(a, "stop");
    await press(b, "back");
    await scores(pair, 1, 1);
    await press(b, "stop");
    await press(a, "back");
    await scores(pair, 2, 1);
    await expectPair(pair, "pos0", "9");
  } else if (kind === "chord") {
    let round = 0;
    for (const [x, y, left, right] of [
      ["low", "mid", 1, 0],
      ["high", "low", 1, 1],
      ["mid", "high", 2, 1],
    ]) {
      await expectPair(pair, "round", String(++round));
      await press(a, x);
      await expectText(a, "mine", x);
      await expectText(b, "mine", "-");
      await press(b, y);
      await scores(pair, left, right);
      await expectPair(pair, "last", x + "," + y);
    }
  } else {
    for (const [p, id, altitude] of [
      [a, "two", 2],
      [b, "two", 4],
      [a, "one", 5],
      [b, "one", 6],
    ]) {
      await press(p, id);
      await scores(pair, altitude, altitude);
    }
  }
  await expectPair(pair, "winner", kind === "lift" ? "both" : "0");
}

// Use a separate fresh server from the browser run. Keep every frame in memory only.
export async function probe(kind, port) {
  const players = [];
  const join = async () => {
    const socket = new WebSocket("ws://127.0.0.1:" + port + "/play");
    const player = { socket, frames: [], send: input => socket.send(JSON.stringify(input)) };
    players.push(player);
    socket.onmessage = event => player.frames.push(JSON.parse(event.data).state);
    await waitFor(() => player.frames.length);
    return player;
  };
  async function waitFor(test) {
    for (let i = 0; i < 150; i++) {
      if (test()) return;
      await delay(20);
    }
    throw Error("expected state not observed");
  }
  const first = { orbit: { dir: 1 }, chord: { round: 1, note: "low" }, lift: { add: 2 } }[kind];
  try {
    const a = await join();
    a.send(first);
    await delay(900);
    for (const state of a.frames) {
      assert.deepEqual(state.scores, [0, 0]);
      if (kind === "chord") assert.equal(state.mine, null);
      if (kind === "orbit") assert.deepEqual(state.positions, [0, 5]);
    }
    const b = await join();
    await delay(450);
    const latest = player => player.frames.at(-1);
    for (const player of players) {
      assert.deepEqual(latest(player).scores, [0, 0]);
      if (kind === "chord") assert.equal(latest(player).mine, null);
      if (kind === "orbit") assert.deepEqual(latest(player).positions, [0, 5]);
    }
    if (kind === "lift") {
      b.send(first);
      a.send({ add: 3 });
      await delay(400);
      assert.deepEqual(latest(a).scores, [0, 0]);
    }
    a.send(first);
    if (kind === "chord") {
      a.send({ round: 1, note: "mid" });
      await waitFor(() => latest(a).mine === "low");
      await delay(350);
      assert.equal(latest(a).mine, "low");
      for (const frame of b.frames) {
        assert.equal(frame.mine, null);
        assert(!JSON.stringify(frame).includes('"low"'));
      }
      b.send({ round: 1, note: "mid" });
    }
    await waitFor(() => players.every(p => latest(p).scores[0] === (kind === "lift" ? 2 : 1)));
    if (kind === "chord") {
      a.send(first);
      await delay(400);
      assert.equal(latest(a).round, 2);
      assert.equal(latest(a).mine, null);
    }
    if (kind === "lift") {
      b.send(first);
      await waitFor(() => latest(a).scores[0] === 4);
      a.send(first);
      await delay(400);
      assert.deepEqual(latest(a).scores, [4, 4]);
    }
  } finally {
    for (const p of players) p.socket.close();
  }
}
