import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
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
    // Station 1 lasts one tick. Remember it even when Playwright polls after station 2.
    await Promise.all(
      pair.map(page =>
        page.evaluate(() => {
          window.sawFirstStation = false;
          const observer = new MutationObserver(() => {
            const label = document.querySelector('[data-testid="pos0"]');
            const box = label?.getBoundingClientRect();
            if (
              box?.width &&
              box.height &&
              label.checkVisibility({ visibilityProperty: true }) &&
              label.innerText.trim() === "1"
            ) {
              window.sawFirstStation = true;
              observer.disconnect();
            }
          });
          observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        }),
      ),
    );
    // Stop as soon as the local score changes, before waiting for the peer to render.
    const stopOnPoint = async (page, id) => {
      await page.waitForFunction(
        key => document.querySelector(`[data-testid="${key}"]`)?.innerText.trim() === "1",
        id,
      );
      await press(page, "stop");
    };
    await press(a, "forward");
    await stopOnPoint(a, "score0");
    await scores(pair, 1, 0);
    for (const page of pair) assert(await page.evaluate(() => window.sawFirstStation));
    await press(b, "back");
    await stopOnPoint(b, "score1");
    await scores(pair, 1, 1);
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

// Allow a public list of notes that was already present at the same path before the choice.
function disclosesLow(value, before) {
  if (value === "low") return before !== value;
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, child]) =>
      (key === "low" && !isDeepStrictEqual(before?.[key], child)) || disclosesLow(child, before?.[key]),
  );
}

// Use a separate fresh server from the browser run. Keep every frame in memory only.
export async function probe(kind, port) {
  const players = [];
  let failed = false;
  function connected() {
    assert(!failed && players.every(p => p.socket.readyState === WebSocket.OPEN), "unexpected disconnect");
  }
  async function waitFor(test) {
    for (let i = 0; i < 150; i++) {
      if (failed) throw Error("socket failed");
      if (test()) return;
      await delay(20);
    }
    throw Error("expected state not observed");
  }
  async function join() {
    const socket = new WebSocket("ws://127.0.0.1:" + port + "/play");
    const player = { socket, frames: [], send: input => socket.send(JSON.stringify(input)) };
    players.push(player);
    socket.onclose = socket.onerror = () => {
      failed = true;
    };
    socket.onmessage = event => {
      try {
        player.frames.push(JSON.parse(event.data));
      } catch {
        failed = true;
      }
    };
    await waitFor(() => player.frames.length);
    connected();
    return player;
  }
  const first = { orbit: { dir: 1 }, chord: { round: 1, note: "low" }, lift: { add: 2 } }[kind];
  const latest = player => player.frames.at(-1).state;
  const points = target =>
    players.every(player => {
      const scores = latest(player).scores;
      return scores.length === 2 && scores[0] === target && scores[1] === (kind === "lift" ? target : 0);
    });
  try {
    const a = await join();
    a.send(first);
    await delay(900);
    const b = await join();
    await delay(450);
    if (kind === "lift") {
      b.send(first);
      a.send({ add: 3 });
      await delay(400);
    }
    connected();
    for (const player of players) {
      for (const { state } of player.frames) {
        assert.deepEqual(state.scores, [0, 0]);
        if (kind === "chord") assert.equal(state.mine, null);
        if (kind === "orbit") assert.deepEqual(state.positions, [0, 5]);
      }
    }
    const before = b.frames.at(-1);
    const count = b.frames.length;
    a.send(first);
    if (kind === "chord") {
      const replacement = { round: 1, note: "mid" };
      a.send(replacement);
      await waitFor(() => latest(a).mine === "low");
      await delay(100);
      a.send(replacement);
      await delay(550);
      connected();
      assert.equal(latest(a).mine, "low");
      for (const frame of b.frames.slice(count)) {
        assert.equal(frame.state.mine, null);
        assert(!disclosesLow(frame, before), "unrevealed note");
      }
      b.send({ round: 1, note: "mid" });
    }
    await waitFor(() => points(kind === "lift" ? 2 : 1));
    if (kind === "chord") {
      a.send(first);
      await delay(650);
      connected();
      assert.equal(latest(a).round, 2);
      assert.equal(latest(a).mine, null);
      a.send({ round: 2, note: "high" });
      await waitFor(() => latest(a).mine === "high");
      b.send({ round: 2, note: "mid" });
      await waitFor(() => points(2));
    }
    if (kind === "lift") {
      b.send(first);
      await waitFor(() => points(4));
      a.send(first);
      await delay(650);
      connected();
      for (const p of players) assert.deepEqual(latest(p).scores, [4, 4]);
      a.send({ add: 1 });
      await waitFor(() => points(5));
      b.send({ add: 1 });
      await waitFor(() => points(6));
    }
    connected();
  } finally {
    for (const p of players) p.socket.close();
  }
}
