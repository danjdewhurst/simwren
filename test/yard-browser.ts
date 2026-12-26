import { get } from "node:http";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { Page, WebSocketRoute } from "playwright-core";
import { WebSocket } from "ws";
import { launchChrome } from "./chrome.ts";
import { fakeGamepad, gamepad } from "./input-browser.ts";
import { createTraceRecorder, replayTrace } from "../src/testing/index.ts";
import { game, type State, type Move, type View } from "../examples/lantern-yard/game.ts";
import { courier } from "../examples/lantern-yard/bot.ts";
import { rulesRevision } from "../examples/lantern-yard/match.ts";
import { createYardHost } from "../examples/lantern-yard/serve.ts";
import { roundTicks } from "../examples/lantern-yard/timing.ts";
import type { Snapshot } from "../src/game.ts";

// Sample before the compositor clears the WebGL drawing buffer.
async function checkScene(page: Page) {
  const sample = await page.waitForFunction(() => {
    const canvas = document.querySelector("canvas");
    if (!canvas?.getContext("webgl2") || !canvas.width || !canvas.height) return false;
    const sample = document.createElement("canvas");
    sample.width = 32;
    sample.height = 24;
    const context = sample.getContext("2d");
    if (!context) return false;
    context.drawImage(canvas, 0, 0, 32, 24);
    const pixels = context.getImageData(0, 0, 32, 24).data;
    const colors = Array.from(new Uint32Array(pixels.buffer));
    return new Set(colors).size > 16 ? colors : null;
  });
  const colors = await sample.jsonValue();
  assert(colors);
  return colors;
}

declare global {
  interface Window {
    drawAgain: () => void;
    /** Each text of the live region. */
    spoken: (string | null)[];
  }
}

// Set SIMWREN_SHOTS to a directory to save screenshots.
const shots = process.env.SIMWREN_SHOTS;

/** Play a round to the end with real keys. In a duel the rival stands still on a second connection. */
async function play(mode: "duel" | "solo") {
  const { server, sockets } = createYardHost();
  const phone = mode === "solo";
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 720 },
    hasTouch: phone,
    reducedMotion: phone ? "reduce" : "no-preference",
  });
  const errors: string[] = [];
  let rival: WebSocket | undefined;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}`;
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    page.on("pageerror", error => errors.push(error.message));
    let state: View | undefined;
    page.on("websocket", socket =>
      socket.on("framereceived", ({ payload }) => {
        state = JSON.parse(String(payload)).state;
      }),
    );
    /** The host is often busy, so wait for a state and give it a long time. */
    async function until(
      reason: string,
      ready: (state: View) => boolean,
      act?: (state: View) => Promise<void>,
    ) {
      const limit = Date.now() + 150_000;
      while (!state || !ready(state)) {
        assert(Date.now() < limit, reason);
        if (state) await act?.(state);
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      assert.deepEqual(errors, []);
      return state;
    }
    const shot = (name: string) => shots && page.screenshot({ path: `${shots}/yard-${mode}-${name}.png` });
    await page.goto(url);
    await page.getByText("Coral · You").waitFor();
    if (!phone) {
      rival = new WebSocket(`${url.replace("http", "ws")}/play`, { headers: { origin: url } });
      const here = rival;
      here.on("message", () => here.send(JSON.stringify({ x: 0, z: 0, jump: 0, throw: 0 })));
    }
    const first = await until("No start", s => !s.startIn && s.solo === phone);
    const task = phone ? "Hit 10 lanterns with a ball." : "Hit Jade with a ball. First to 5 wins.";
    assert.equal(await page.locator("#status").innerText(), task);
    // The pointer and every control stay in the picture, and no control covers another.
    for (const [width, height] of phone
      ? ([
          [844, 390],
          [390, 844],
        ] as const)
      : ([
          [1024, 600],
          [1280, 720],
        ] as const)) {
      await page.setViewportSize({ width, height });
      // The scene moves the pointer after it draws at the new size, so wait for the canvas and then for one more frame.
      await page.waitForFunction(
        ([width, height]) => {
          const canvas = document.querySelector("canvas");
          return canvas?.width === width && canvas.height === height;
        },
        [width, height] as const,
      );
      await page.evaluate(
        () =>
          new Promise<void>(resolve => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
      );
      await page.locator("#pointer").waitFor();
      const boxes = await page
        .locator("#pointer svg, button:visible, header > div")
        .evaluateAll(nodes =>
          nodes.map(node => ({ pointer: node.tagName === "svg", ...node.getBoundingClientRect().toJSON() })),
        );
      assert.equal(boxes.length, phone ? 15 : 5);
      for (const [i, a] of boxes.entries()) {
        assert(a.left >= 0 && a.top >= 0 && a.right <= width && a.bottom <= height, JSON.stringify(a));
        for (const b of boxes.slice(i + 1)) {
          // The pointer moves over the yard, so it can pass a button.
          const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          assert(apart || a.pointer || b.pointer, `${width}: ${JSON.stringify([a, b])}`);
        }
      }
    }
    await shot("start");

    // Software rendering delays each key, so draw nothing while the bot plays.
    await page.evaluate(() => {
      const gl = WebGL2RenderingContext.prototype;
      const { drawElements, drawElementsInstanced } = gl;
      gl.drawElements = gl.drawElementsInstanced = () => {};
      window.drawAgain = () => Object.assign(gl, { drawElements, drawElementsInstanced });
    });
    const bot = courier(0, 3);
    const down = new Set<string>();
    async function keys(wanted: string[]) {
      for (const key of ["w", "a", "s", "d", "f", "Space"]) {
        if (wanted.includes(key) === down.has(key)) continue;
        if (down.delete(key)) await page.keyboard.up(key);
        else {
          down.add(key);
          await page.keyboard.down(key);
        }
      }
    }
    const end = await until(
      "No result",
      s => s.restIn > 0,
      async s => {
        const move = bot(s, s.tick);
        await keys([
          ...(!move?.x ? [] : [move.x > 0 ? "d" : "a"]),
          ...(!move?.z ? [] : [move.z > 0 ? "s" : "w"]),
          ...(move?.throw ? ["f"] : []),
          ...(move?.jump ? ["Space"] : []),
        ]);
      },
    );
    await keys([]);
    await page.evaluate(() => window.drawAgain());
    const score = end.scores[0] ?? 0;
    const banner = page.locator("#banner");
    // On a slow host the clock can end a solo round before the last lantern.
    const title = !phone ? "You win!" : end.winner === 0 ? "All lanterns hit!" : "Time is up";
    await banner.getByText(title).waitFor();
    assert.match(await banner.innerText(), /Next round in \d s/);
    assert.equal(await page.locator("#coral-line .on").count(), score);
    // The scene hides the pointer after its next frame, which can be later than the banner.
    await page.locator("#pointer").waitFor({ state: "hidden" });
    await shot("result");
    const next = await until("No new round", s => s.round === end.round + 1);
    assert.deepEqual([next.scores, next.balls, next.winner], [[0, 0], [], null]);
    // On a slow host the duel can start as a later round. Coral starts each odd round on the left.
    const side = end.round % 2 ? 1 : -1;
    assert.equal(Math.sign(next.players[0]?.x ?? 0), side, "Coral starts on the other side");
    assert(first.round < next.round);
    await page.locator("#coral-line .on").waitFor({ state: "detached" });
    await until("The next round does not start", s => !s.startIn && s.clock < roundTicks);
  } finally {
    rival?.close();
    await context.close();
    sockets.close();
    server.close();
  }
}

/**
 * Draw chosen states, so each picture and each message is exact. No host runs the rules here.
 * It checks that no button hides a courier, that a replay keeps the best time, and what a screen reader hears.
 */
async function staged() {
  const { server, sockets } = createYardHost();
  const context = await browser.newContext({ hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    let socket: WebSocketRoute | undefined;
    await page.routeWebSocket(/\/play$/, route => {
      socket = route;
    });
    await page.addInitScript(() => {
      window.spoken = [];
      document.addEventListener("DOMContentLoaded", () => {
        const node = document.querySelector("#announce");
        if (!node) throw new Error("No live region");
        new MutationObserver(() => window.spoken.push(node.textContent)).observe(node, { childList: true });
      });
    });
    await page.setViewportSize({ width: 667, height: 375 });
    await page.goto(`http://127.0.0.1:${address.port}`);
    const base = game.view(game.initial(), 0);
    let tick = 0;
    const send = (state: Partial<View>, rival = false, more: Partial<Snapshot<View>> = {}) => {
      tick++;
      const view = { ...base, startIn: 0, solo: !rival, ...state, tick };
      const frame: Snapshot<View> = { slot: 0, connected: [true, rival], state: view, tick, ack: 0, ...more };
      assert(socket, "The page did not connect");
      socket.send(JSON.stringify(frame));
    };

    // Compare a picture with the courier in a corner with one that has it at the back. The clock names the picture.
    let clock = 1500;
    async function draw(x: number, z: number) {
      clock -= 25;
      const players = base.players.map((player, i) => (i ? { ...player, x: 0, z: -5 } : { ...player, x, z }));
      send({ players, clock, round: clock, restIn: 100, winner: 0 }, true);
      const left = clock / 25;
      const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
      await page.waitForFunction(text => document.querySelector("#time")?.textContent === text, time);
      return page.evaluate(
        () =>
          new Promise<{ width: number; red: number[] }>(resolve => {
            // The scene asked for its next frame first, so its picture is ready in the second callback.
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const canvas = document.querySelector("canvas");
                const copy = document.createElement("canvas");
                copy.width = innerWidth;
                copy.height = innerHeight;
                const context = copy.getContext("2d");
                if (!canvas || !context) throw new Error("No canvas");
                context.drawImage(canvas, 0, 0, innerWidth, innerHeight);
                const { data } = context.getImageData(0, 0, innerWidth, innerHeight);
                resolve({ width: innerWidth, red: Array.from(data.filter((_, i) => i % 4 === 0)) });
              }),
            );
          }),
      );
    }
    send({}, true);
    for (const [width, height] of [
      [667, 375],
      [844, 390],
      [375, 667],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(w => innerWidth === w, width);
      for (const side of [-1, 1]) {
        const x = side * 8.5;
        // On a tall screen the picture follows the courier, so the empty picture needs the same place.
        const [empty, corner] = [await draw(x, -5.5), await draw(x, 5.5)];
        const lit = corner.red.flatMap((red, i) => (red - (empty.red[i] ?? 0) > 60 ? [i] : []));
        const front = lit.filter(i => Math.floor(i / width) > height / 2);
        assert(front.length > 40, `${width}: the courier is not in the picture`);
        const columns = front.map(i => i % width).sort((a, b) => a - b);
        const rows = front.map(i => Math.floor(i / width)).sort((a, b) => a - b);
        // Leave out single pixels at both ends.
        const cut = Math.floor(front.length / 50);
        const box = {
          left: columns[cut] ?? 0,
          right: columns.at(-1 - cut) ?? 0,
          top: rows[cut] ?? 0,
          bottom: rows.at(-1 - cut) ?? 0,
        };
        const buttons = await page
          .locator("nav button")
          .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON() as DOMRect));
        assert.equal(buttons.length, 10);
        const pad = { left: 0, top: Math.min(...buttons.map(b => b.top)), right: 0, bottom: height };
        pad.right = Math.max(...buttons.filter(b => b.right < width / 2).map(b => b.right));
        for (const b of [pad, ...buttons])
          assert(
            box.right < b.left || box.left > b.right || box.bottom < b.top || box.top > b.bottom,
            `${width}×${height}: a button hides the courier: ${JSON.stringify([box, b])}`,
          );
        if (shots) await page.screenshot({ path: `${shots}/yard-corner-${width}-${side}.png` });
      }
    }

    // Each message is spoken once, although the banner and the clock change in between.
    const spoken = () => page.evaluate(() => window.spoken.splice(0));
    const hear = async (text: string) => {
      await page.waitForFunction(t => document.querySelector("#announce")?.textContent === t, text);
      assert.deepEqual(await spoken(), [text]);
    };
    await spoken();
    const round = 5000;
    for (const startIn of [50, 45, 30, 20, 1]) send({ round, startIn }, true);
    await hear("Get ready. Hit Jade with a ball. First to 5 wins.");
    for (const left of [2249, 2225, 2200, 2000]) send({ round, clock: left, scores: [2, 1] }, true);
    await hear("Go!");
    for (const left of [1000, 990, 960]) send({ round, clock: left, scores: [3, 1] }, true);
    await hear("You hit Jade! You 3, Jade 1.");
    assert.equal(await page.locator("#coral-score").textContent(), "3 of 5");
    assert.equal(await page.locator("#jade-score").textContent(), "1 of 5");
    for (const restIn of [150, 125, 100, 25])
      send({ round, clock: 900, scores: [5, 1], winner: 0, restIn }, true);
    await hear("You win. You 5, Jade 1. Next round in 6 seconds.");
    for (let i = 0; i < 3; i++) send({ round: round + 1, clock: 0, scores: [2, 2] }, true);
    await hear("Time is up. The next hit wins!");

    // Both players read who won, with and without a name. A name stands alone in its sentence.
    const over = (winner: number, slot: number, names?: string[]) =>
      send({ round, clock: 900, scores: winner ? [1, 5] : [5, 1], winner, restIn: 100 }, true, {
        slot,
        connected: [true, true],
        ...(names && { names }),
      });
    const reads = async (status: string, title: string) => {
      await page.waitForFunction(text => document.querySelector("#status")?.textContent === text, status);
      assert.equal(await page.locator("#banner strong").textContent(), title);
    };
    const named = ["Ana", "דנה"];
    for (const slot of [0, 1]) {
      over(slot, slot);
      await reads("You win the duel.", "You win!");
      over(1 - slot, slot);
      await reads(`${["Jade", "Coral"][slot]} wins the duel.`, `${["Jade", "Coral"][slot]} wins`);
      over(1 - slot, slot, named);
      const rival = `\u2068${named[1 - slot]}\u2069`;
      await reads(`${rival} wins the duel.`, `${rival} wins`);
      assert.equal(await page.locator("#status bdi").textContent(), rival);
      assert.equal(await page.locator(slot ? "#coral" : "#jade").textContent(), rival);
      over(slot, slot, named);
      await reads("You win the duel.", "You win!");
    }
    // A name is text, so markup in it stays visible.
    over(1, 0, ["Ana", "<img src=x><b>Bo"]);
    await reads("\u2068<img src=x><b>Bo\u2069 wins the duel.", "\u2068<img src=x><b>Bo\u2069 wins");
    assert.equal(await page.locator("img").count(), 0);
    // A new rival takes the seat after a hit. The name of the old one goes from the status and the live region.
    const hit = (score: number, name: string) =>
      send({ round, clock: 900, scores: [score, 0] }, true, { names: ["Ana", name] });
    hit(0, "Bo");
    hit(1, "Bo");
    await page.waitForFunction(() => document.querySelector("#status")?.textContent?.includes("Bo"));
    hit(1, "Cy");
    await page.waitForFunction(() => {
      const texts = ["#status", "#announce"].map(id => document.querySelector(id)?.textContent ?? "");
      return texts.every(text => text.includes("Cy") && !text.includes("Bo"));
    });

    // The player pauses a replay before the last lantern and returns after the result.
    for (const left of [1300, 1290, 1280]) send({ round: round + 2, clock: left, scores: [9, 0] });
    await page.locator("#status").getByText("Hit 10 lanterns with a ball.").waitFor();
    await page.evaluate(() => {
      const toggle = document.querySelector<HTMLButtonElement>("#replay button");
      toggle?.click();
      toggle?.click();
    });
    await page.getByRole("button", { name: "Play", exact: true }).waitFor();
    await spoken();
    const won = { scores: [10, 0], winner: 0 };
    for (const restIn of [150, 75, 1]) send({ round: round + 2, clock: 1250, restIn, ...won });
    await hear("You hit all lanterns in 40.0 seconds. Best time 40.0 seconds. Next round in 6 seconds.");
    assert.equal(await page.locator("#banner").isVisible(), false, "The replay shows the earlier time");
    send({ round: round + 3, clock: 2000 });
    await page.getByRole("button", { name: "Live", exact: true }).click();
    send({ round: round + 3, clock: 1000, restIn: 150, ...won });
    await page.locator("#banner").getByText("50.0 s · Best 40.0 s · Next round in 6 s").waitFor();
  } finally {
    await context.close();
    sockets.close();
    server.close();
  }
}

const browser = await launchChrome({
  args: ["--enable-unsafe-swiftshader"],
});
// Joining the second player starts a fresh trace of the two-client world.
let trace = createTraceRecorder<State, Move>("lantern-yard", rulesRevision, game.initial());
let idleFrames = 0;
const { server, sockets } = createYardHost(initial => {
  trace = createTraceRecorder<State, Move>("lantern-yard", rulesRevision, initial);
  return {
    record(inputs, state) {
      idleFrames = inputs[0] === null ? idleFrames + 1 : 0;
      trace.record(inputs, state);
    },
    finish() {},
  };
});
try {
  // Pass "staged" to run only the checks with chosen states.
  await (process.argv[2] === "staged" ? staged() : full());
} finally {
  await browser.close();
  sockets.close();
  server.close();
}

async function full() {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  const foreign = await new Promise<number | undefined>((resolve, reject) => {
    get(url, { headers: { host: "unrelated.example" } }, res => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject);
  });
  assert.equal(foreign, 403);
  const desktop = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors: string[] = [];
  const received = new EventEmitter();
  function monitor(page: Page) {
    const frames = new Map<number, Snapshot<View>>();
    page.setDefaultTimeout(45_000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("websocket", socket =>
      socket.on("framereceived", ({ payload }) => {
        const frame: Snapshot<View> = JSON.parse(String(payload));
        if (frame.connected.every(Boolean)) frames.set(frame.state.tick, frame);
        received.emit("snapshot");
      }),
    );
    return frames;
  }
  const sent: Move[] = [];
  desktop.on("websocket", socket =>
    socket.on("framesent", ({ payload }) => sent.push(JSON.parse(String(payload)))),
  );
  const first = monitor(desktop);
  const second = monitor(phone);

  // Input may finish after a short jump. Check the history at matching ticks.
  async function shared(action: string, ready: (state: View) => boolean) {
    const signal = AbortSignal.timeout(45_000);
    for (;;) {
      assert.deepEqual(errors, []);
      for (const [tick, frame] of first) {
        const other = second.get(tick);
        if (!other || !ready(frame.state)) continue;
        assert.equal(frame.slot, 0);
        assert.equal(other.slot, 1);
        // Only the press ID belongs to one seat.
        assert.deepEqual(
          { ...frame.state, press: 0 },
          { ...other.state, press: 0 },
          `${action} at tick ${tick}`,
        );
        first.clear();
        second.clear();
        return frame.state;
      }
      try {
        await once(received, "snapshot", { signal });
      } catch (cause) {
        throw new Error(`No shared snapshot for ${action}`, { cause });
      }
    }
  }

  // Suppress acknowledgements on one client to simulate a delayed return path.
  await desktop.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
    if (!descriptor?.set) throw new Error("Missing WebSocket message setter");
    Object.defineProperty(WebSocket.prototype, "onmessage", {
      set(handler) {
        descriptor.set?.call(this, (event: MessageEvent) => {
          const data = JSON.stringify({ ...JSON.parse(event.data), ack: 0 });
          handler.call(this, new MessageEvent("message", { data }));
        });
      },
    });
  });
  await desktop.goto(url);
  await desktop.getByText("Coral · You").waitFor();
  await phone.goto(url);
  await phone.getByText("Jade · You").waitFor();
  const start = await shared("start", state => !state.solo && !state.startIn);
  assert.equal(start.crates.length, 6);
  assert.equal(start.balls.length, 0);
  const [coral, jade] = start.players;
  assert(coral && jade);
  await Promise.all([checkScene(desktop), checkScene(phone)]);

  // Reverse before the next snapshot. The released key must not cancel the current direction.
  await desktop.evaluate(() => {
    for (const [type, code] of [
      ["keydown", "KeyA"],
      ["keyup", "KeyA"],
      ["keydown", "KeyD"],
    ] as const)
      document.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
  });
  await shared("first movement", s => (s.players[0]?.x ?? coral.x) > coral.x);
  assert.equal(sent.find(move => move.x)?.x, 1);

  await shared("keyboard move", state => (state.players[0]?.x ?? coral.x) > coral.x + 0.5);
  await desktop.evaluate(() => document.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyD" })));
  await desktop.keyboard.press("Space");
  await shared("keyboard jump", state => (state.players[0]?.y ?? 0) > coral.y + 0.5);
  await desktop.keyboard.down("w");
  await desktop.keyboard.press("f");
  const thrown = await shared("keyboard throw", state => state.balls.length >= 1);
  const later = await shared("delayed acknowledgement", s => s.tick >= thrown.tick + 15);
  assert.equal(later.balls.length, 1, "released throw repeated during movement");
  await desktop.keyboard.up("w");
  await desktop.keyboard.down("a");
  await shared("held before Command", s => s.players[0]?.dx === -1);
  await desktop.keyboard.down("Meta");
  await desktop.keyboard.up("Meta");
  // Test accepted commands. A collision can move an idle courier.
  idleFrames = 0;
  await shared("Command clears the held direction", () => idleFrames >= 8);
  await desktop.keyboard.up("a");

  // A simulated stick turns to the nearest of the eight directions that the rules accept.
  await fakeGamepad(desktop);
  sent.length = 0;
  await desktop.evaluate(() => window.simwrenPad?.tilt(0.4, 0.5));
  await shared("stick south-east", s => (s.players[0]?.dx ?? 0) > 0.7 && (s.players[0]?.dz ?? 0) > 0.7);
  // Each step needs a new direction, because a courier without a command keeps the last one.
  await desktop.evaluate(() => window.simwrenPad?.tilt(-0.3, 0.05));
  await shared("stick west", s => s.players[0]?.dx === -1 && s.players[0].dz === 0);
  // The border between two directions is at 22.5 degrees.
  await desktop.evaluate(() => window.simwrenPad?.tilt(0.47, 0.171));
  await shared("stick at 20 degrees", s => s.players[0]?.dx === 1 && s.players[0].dz === 0);
  await desktop.evaluate(() => window.simwrenPad?.tilt(0.453, 0.211));
  await shared("stick at 25 degrees", s => (s.players[0]?.dx ?? 0) > 0.7 && (s.players[0]?.dz ?? 0) > 0.7);
  assert(sent.every(move => [-1, 0, 1].includes(move.x) && [-1, 0, 1].includes(move.z)));
  await desktop.evaluate(() => window.simwrenPad?.tilt(0, 0));
  // The desktop page hides the Jump and Throw buttons. Their gamepad buttons must still work.
  await desktop.evaluate(() => window.simwrenPad?.set(0, true));
  await shared("gamepad jump", s => (s.players[0]?.y ?? 0) > coral.y + 0.5);
  await desktop.evaluate(() => window.simwrenPad?.set(0, false));
  await gamepad(desktop, 2, true);
  await gamepad(desktop, 2, false);
  const shot = await shared("gamepad throw", state => state.balls.length >= 2);
  // A slow frame can hold the button for more than one throw.
  const { balls } = await shared("gamepad release", s => s.tick >= shot.tick + 15);

  const touch = await phone.context().newCDPSession(phone);
  const left = await phone.locator("[data-key=left]").boundingBox();
  assert(left);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: left.x + left.width / 2, y: left.y + left.height / 2 }],
  });
  await shared("touch move", state => (state.players[1]?.x ?? jade.x) < jade.x - 0.5);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await phone.locator("[data-key=jump]").tap();
  await shared("touch jump", state => (state.players[1]?.y ?? 0) > jade.y + 0.5);
  await phone.locator("[data-key=throw]").tap();
  const touchShot = await shared("touch throw", state => state.balls.length === balls.length + 1);
  await shared("throw cooldown", s => s.tick > touchShot.tick + 10);

  await phone.locator("[data-key=throw]").click({ button: "right" });
  // The pages can hold frames from before the click. Count from the first frame after it.
  first.clear();
  second.clear();
  const rightClick = await shared("secondary click", () => true);
  const afterClick = await shared("no extra ball", s => s.tick > rightClick.tick + 12);
  assert.equal(afterClick.balls.length, balls.length + 1);
  const side = await checkScene(phone);
  const camera = phone.locator("#camera");
  assert.equal(await camera.innerText(), "Overhead");
  await camera.tap();
  assert.equal(await camera.innerText(), "Side view");
  const above = await checkScene(phone);
  assert(
    above.filter((color, i) => side[i] !== color).length > 150,
    "camera must change the scene projection",
  );
  await camera.tap();
  assert.equal(await camera.innerText(), "Overhead");
  assert.deepEqual(errors, []);
  const recorded = trace.snapshot();
  assert(recorded.steps.some(step => step.expectedState.view.balls.length === balls.length + 1));
  const replay = replayTrace(game, JSON.parse(JSON.stringify(recorded)), rulesRevision);
  assert(replay.ok, "Live match diverged on replay");
  assert.equal(replay.ticks, recorded.steps.length);
  await Promise.all([desktop.close(), phone.close()]);
  await staged();
  for (const mode of ["duel", "solo"] as const) await play(mode);
}
