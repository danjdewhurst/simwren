import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { chromium, type Page } from "playwright-core";
import { createTraceRecorder, replayTrace } from "../src/testing/index.ts";
import { game, type State, type Move, type View } from "../examples/lantern-yard/game.ts";
import { createYardHost } from "../examples/lantern-yard/serve.ts";
import type { Snapshot } from "../src/game.ts";

// Sample before the compositor clears the WebGL drawing buffer.
async function checkScene(page: Page) {
  await page.waitForFunction(() => {
    const canvas = document.querySelector("canvas");
    if (!canvas?.getContext("webgl2") || !canvas.width || !canvas.height) return false;
    const sample = document.createElement("canvas");
    sample.width = 32;
    sample.height = 24;
    const context = sample.getContext("2d");
    if (!context) return false;
    context.drawImage(canvas, 0, 0, 32, 24);
    const pixels = context.getImageData(0, 0, 32, 24).data;
    return new Set(new Uint32Array(pixels.buffer)).size > 16;
  });
}

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? process.env.CHROME_PATH,
  args: ["--enable-unsafe-swiftshader"],
});
// Joining the second player starts a fresh trace of the two-client world.
let trace = createTraceRecorder<State, Move>("lantern-yard", "1", game.initial());
const { server, sockets } = createYardHost(initial => {
  trace = createTraceRecorder<State, Move>("lantern-yard", "1", initial);
  return { record: trace.record, finish() {} };
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  const desktop = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors: string[] = [];
  const received = new EventEmitter();
  function monitor(page: Page) {
    const frames = new Map<number, Snapshot<View>>();
    page.setDefaultTimeout(10000);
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
  const first = monitor(desktop);
  const second = monitor(phone);

  // Input may finish after a short jump. Check the history at matching ticks.
  async function shared(action: string, ready: (state: View) => boolean) {
    const signal = AbortSignal.timeout(10000);
    for (;;) {
      assert.deepEqual(errors, []);
      for (const [tick, frame] of first) {
        const other = second.get(tick);
        if (!other || !ready(frame.state)) continue;
        assert.equal(frame.slot, 0);
        assert.equal(other.slot, 1);
        assert.deepEqual(frame.state, other.state, `${action} at tick ${tick}`);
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

  await desktop.goto(url);
  await desktop.getByText("Coral · You").waitFor();
  await phone.goto(url);
  await phone.getByText("Jade · You").waitFor();
  const start = await shared("join", state => state.tick > 2);
  assert.equal(start.crates.length, 6);
  assert.equal(start.balls.length, 0);
  const [coral, jade] = start.players;
  assert(coral && jade);
  await Promise.all([checkScene(desktop), checkScene(phone)]);

  await desktop.keyboard.down("d");
  await shared("keyboard move", state => (state.players[0]?.x ?? coral.x) > coral.x + 0.5);
  await desktop.keyboard.up("d");
  await desktop.keyboard.press("Space");
  await shared("keyboard jump", state => (state.players[0]?.y ?? 0) > coral.y + 0.5);
  await desktop.keyboard.press("f");
  await shared("keyboard throw", state => state.balls.length === 1);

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
  await shared("touch throw", state => state.balls.length === 2);

  const camera = phone.locator("#camera");
  assert.equal(await camera.innerText(), "Overhead");
  await camera.tap();
  assert.equal(await camera.innerText(), "Side view");
  await checkScene(phone);
  await camera.tap();
  assert.equal(await camera.innerText(), "Overhead");
  assert.deepEqual(errors, []);
  const recorded = trace.snapshot();
  assert(recorded.steps.some(step => step.expectedState.view.balls.length === 2));
  const replay = replayTrace(game, JSON.parse(JSON.stringify(recorded)), "1");
  assert(replay.ok, "Live match diverged on replay");
  assert.equal(replay.ticks, recorded.steps.length);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
