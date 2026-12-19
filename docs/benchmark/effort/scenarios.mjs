import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";

export function checkTramStops(stops) {
  assert.deepEqual(stops, ["2", "6"], "trams must score at the active markets");
}

export async function scenario(kind, a, b, scores, expectText, expectPair) {
  const pair = [a, b];
  const press = async (p, id) => {
    const button = p.getByTestId(id);
    if (p === b) await button.tap();
    else await button.click();
  };
  const tram = kind === "tram";
  if (kind === "orbit" || tram) {
    await expectPair(pair, "pos0", "0");
    await expectPair(pair, "pos1", tram ? "8" : "5");
    // Station 1 lasts one tick. Remember it even when Playwright polls after station 2.
    await Promise.all(
      pair.map(page =>
        page.evaluate(trackMarkets => {
          window.sawFirstStation = false;
          window.firstStops = [null, null];
          const observer = new MutationObserver(() => {
            if (trackMarkets) {
              for (const slot of [0, 1]) {
                if (window.firstStops[slot] !== null) continue;
                const score = document.querySelector(`[data-testid="score${slot}"]`);
                if (score?.innerText.trim() !== "1") continue;
                // Let the client finish its next render before we sample the position.
                window.firstStops[slot] = "pending";
                requestAnimationFrame(() => requestAnimationFrame(() => {
                  const label = document.querySelector(`[data-testid="pos${slot}"]`);
                  window.firstStops[slot] = label?.innerText.trim();
                }));
              }
            }
            const label = document.querySelector('[data-testid="pos0"]');
            const box = label?.getBoundingClientRect();
            if (
              box?.width &&
              box.height &&
              label.checkVisibility({ visibilityProperty: true }) &&
              label.innerText.trim() === "1"
            ) {
              window.sawFirstStation = true;
              if (!trackMarkets) observer.disconnect();
            }
          });
          observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        }, tram),
      ),
    );
    // Stop as soon as the local score changes, before waiting for the peer to render.
    const stopOnPoint = async (page, id) => {
      await page.waitForFunction(
        key => document.querySelector(`[data-testid="${key}"]`)?.innerText.trim() === "1",
        id,
      );
      await press(page, tram ? "park" : "stop");
    };
    await press(a, tram ? "right" : "forward");
    await stopOnPoint(a, "score0");
    await scores(pair, 1, 0);
    for (const page of pair) assert(await page.evaluate(() => window.sawFirstStation));
    await press(b, tram ? "left" : "back");
    await stopOnPoint(b, "score1");
    await scores(pair, 1, 1);
    if (tram) {
      for (const page of pair) {
        await page.waitForFunction(() => window.firstStops.every(stop => stop !== null && stop !== "pending"));
        checkTramStops(await page.evaluate(() => window.firstStops));
      }
      const position = Number(await a.getByTestId("pos0").innerText());
      assert(position <= 4, "Evaluator parked the first tram too late. Retry in isolation.");
    }
    await press(a, tram ? "right" : "back");
    await scores(pair, 2, 1);
    await expectPair(pair, "pos0", tram ? "4" : "9");
  } else if (kind === "chord" || kind === "seal") {
    let round = 0;
    for (const [x, y, left, right] of kind === "seal" ? [
      ["oak", "ash", 1, 0],
      ["ash", "oak", 1, 1],
      ["elm", "oak", 2, 1],
    ] : [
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
    for (const [p, id, altitude] of kind === "kiln" ? [
      [a, "large", 2],
      [b, "large", 4],
      [a, "small", 5],
      [b, "small", 6],
      [a, "small", 7],
    ] : [
      [a, "two", 2],
      [b, "two", 4],
      [a, "one", 5],
      [b, "one", 6],
    ]) {
      await press(p, id);
      await scores(pair, altitude, altitude);
    }
  }
  await expectPair(pair, "winner", kind === "lift" || kind === "kiln" ? "both" : "0");
}

// Allow a public list of notes that was already present at the same path before the choice.
function disclosesChoice(value, before, choice) {
  if (value === choice) return before !== value;
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(
    ([key, child]) =>
      (key === choice && !isDeepStrictEqual(before?.[key], child)) || disclosesChoice(child, before?.[key], choice),
  );
}

// A reveal can precede scoring. Do not treat a frame as public before the rival commits.
function checkPrivateFrames(player, start, committed, choice, reply, round) {
  const before = player.frames[start - 1];
  for (let i = start; i < player.frames.length; i++) {
    const frame = player.frames[i];
    const { scores, last } = frame.state;
    const revealed = isDeepStrictEqual(last, [choice, reply]) || last === choice + "," + reply;
    if (i >= committed && (scores[0] === round || frame.state.round > round || revealed)) return;
    assert(!disclosesChoice(frame, before, choice), "unrevealed choice");
  }
  assert.fail("missing reveal");
}

// Use a separate fresh server from the browser run. Keep every frame in memory only.
export async function probe(kind, port, delay = sleep) {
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
  const privateTurn = kind === "chord" || kind === "seal";
  const coop = kind === "lift" || kind === "kiln";
  const [low, mid, high] = kind === "seal" ? ["oak", "ash", "elm"] : ["low", "mid", "high"];
  const choose = (round, value) => ({ round, [kind === "seal" ? "seal" : "note"]: value });
  const add = value => ({ [kind === "kiln" ? "heat" : "add"]: value });
  const first = privateTurn ? choose(1, low) : coop ? add(2) : { dir: 1 };
  const latest = player => player.frames.at(-1).state;
  const points = target =>
    players.every(player => {
      const scores = latest(player).scores;
      return scores.length === 2 && scores[0] === target && scores[1] === (coop ? target : 0);
    });
  try {
    const a = await join();
    a.send(first);
    await delay(900);
    const b = await join();
    await delay(450);
    if (coop) {
      b.send(first);
      a.send(add(3));
      await delay(400);
    }
    connected();
    for (const player of players) {
      for (const { state } of player.frames) {
        assert.deepEqual(state.scores, [0, 0]);
        if (privateTurn) assert.equal(state.mine, null);
        if (!coop && !privateTurn) assert.deepEqual(state.positions, [0, kind === "tram" ? 8 : 5]);
      }
    }
    const count = b.frames.length;
    let committed;
    a.send(first);
    if (privateTurn) {
      const replacement = choose(1, mid);
      a.send(replacement);
      await waitFor(() => latest(a).mine === low);
      await delay(100);
      a.send(replacement);
      await delay(550);
      connected();
      assert.equal(latest(a).mine, low);
      for (const frame of b.frames.slice(count)) {
        assert.equal(frame.state.mine, null);
        assert.deepEqual(frame.state.scores, [0, 0]);
      }
      committed = b.frames.length;
      b.send(choose(1, mid));
    }
    await waitFor(() => points(coop ? 2 : 1));
    if (privateTurn) {
      checkPrivateFrames(b, count, committed, low, mid, 1);
      a.send(first);
      await delay(650);
      connected();
      assert.equal(latest(a).round, 2);
      assert.equal(latest(a).mine, null);
      const next = b.frames.length;
      a.send(choose(2, high));
      await waitFor(() => latest(a).mine === high);
      assert.deepEqual(latest(b).scores, [1, 0]);
      const reply = kind === "seal" ? low : mid;
      committed = b.frames.length;
      b.send(choose(2, reply));
      await waitFor(() => points(2));
      checkPrivateFrames(b, next, committed, high, reply, 2);
    }
    if (coop) {
      b.send(first);
      await waitFor(() => points(4));
      a.send(first);
      await delay(650);
      connected();
      for (const p of players) assert.deepEqual(latest(p).scores, [4, 4]);
      a.send(add(1));
      await waitFor(() => points(5));
      b.send(add(1));
      await waitFor(() => points(6));
      if (kind === "kiln") {
        a.send(add(1));
        await waitFor(() => points(7));
      }
    }
    connected();
  } finally {
    for (const p of players) p.socket.close();
  }
}
