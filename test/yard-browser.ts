import { get } from "node:http";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { Page } from "playwright-core";
import { launchChrome } from "./chrome.ts";
import { fakeGamepad, gamepad } from "./input-browser.ts";
import { createTraceRecorder, replayTrace } from "../src/testing/index.ts";
import { game, type State, type Move, type View } from "../examples/lantern-yard/game.ts";
import { createYardHost } from "../examples/lantern-yard/serve.ts";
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

const browser = await launchChrome({
  args: ["--enable-unsafe-swiftshader"],
});
// Joining the second player starts a fresh trace of the two-client world.
let trace = createTraceRecorder<State, Move>("lantern-yard", "1", game.initial());
let idleFrames = 0;
const { server, sockets } = createYardHost(initial => {
  trace = createTraceRecorder<State, Move>("lantern-yard", "1", initial);
  return {
    record(inputs, state) {
      idleFrames = inputs[0] === null ? idleFrames + 1 : 0;
      trace.record(inputs, state);
    },
    finish() {},
  };
});
try {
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
  const start = await shared("join", state => state.tick > 2);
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
  assert.equal(sent[0]?.x, 1);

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
  await desktop.evaluate(() => window.simwrenPad?.tilt(-0.3, 0.05));
  await shared("stick west", s => s.players[0]?.dx === -1 && s.players[0].dz === 0);
  await desktop.evaluate(() => window.simwrenPad?.tilt(0.4, 0.5));
  await shared("stick south-east", s => (s.players[0]?.dx ?? 0) > 0.7 && (s.players[0]?.dz ?? 0) > 0.7);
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
  const rightClick = await shared("secondary click", s => s.tick > 0);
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
  const replay = replayTrace(game, JSON.parse(JSON.stringify(recorded)), "1");
  assert(replay.ok, "Live match diverged on replay");
  assert.equal(replay.ticks, recorded.steps.length);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
