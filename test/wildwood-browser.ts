import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { Page } from "playwright-core";
import { changeScreen, launchChrome } from "./chrome.ts";
import { checkCountdown } from "./countdown.ts";
import { fakeGamepad } from "./input-browser.ts";
import { createTraceRecorder, replayTrace } from "../src/testing/index.ts";
import { game, type Move, type State } from "../examples/wildwood/game.ts";
import { createWildwoodHost } from "../examples/wildwood/serve.ts";
import type { Snapshot } from "../src/game.ts";

// Read before the compositor clears WebGL. Require a substantial change across
// the scene so a bobbing gem or an idle animation cannot pass a camera check.
async function scene(page: Page, previous: number[] = []) {
  const sample = await page.waitForFunction(before => {
    const canvas = document.querySelector("canvas");
    if (!canvas?.getContext("webgl2")) return false;
    const small = document.createElement("canvas");
    small.width = 32;
    small.height = 24;
    const ctx = small.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(canvas, 0, 0, 32, 24);
    const colors = Array.from(new Uint32Array(ctx.getImageData(0, 0, 32, 24).data.buffer));
    if (new Set(colors).size < 16 || colors.filter((v, i) => v !== before[i]).length < 150) return false;
    return colors;
  }, previous);
  const colors = await sample.jsonValue();
  assert(colors);
  return colors;
}

const browser = await launchChrome({
  args: ["--enable-unsafe-swiftshader"],
});
let trace = createTraceRecorder<State, Move>("wildwood", "1", game.initial());
const { server, sockets } = createWildwoodHost(initial => {
  trace = createTraceRecorder<State, Move>("wildwood", "1", initial);
  return {
    record(inputs, state) {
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
  // Reduce the WebGL buffer cost on software renderers without changing CSS coordinates.
  const desktop = await browser.newPage({ deviceScaleFactor: 0.5, viewport: { width: 1100, height: 800 } });
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors: string[] = [];
  const updates = new EventEmitter();
  let sent = 0;
  const latest = new Map<Page, Move>();
  function monitor(page: Page) {
    page.on("websocket", socket =>
      socket.on("framesent", ({ payload }) => {
        if (page === desktop) sent++;
        latest.set(page, JSON.parse(String(payload)));
        updates.emit("command");
      }),
    );
    const frames = new Map<number, Snapshot<State>>();
    page.setDefaultTimeout(45000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(`${message.location().url} ${message.text()}`);
    });
    page.on("websocket", socket =>
      socket.on("framereceived", ({ payload }) => {
        const frame: Snapshot<State> = JSON.parse(String(payload));
        if (page === desktop && !frame.connected[1]) updates.emit("solo");
        if (frame.connected.every(Boolean) && frame.tick !== undefined) frames.set(frame.tick, frame);
        updates.emit("snapshot");
      }),
    );
    return frames;
  }
  const first = monitor(desktop);
  const second = monitor(phone);

  // Short actions can finish before the slower client presents a frame.
  async function shared(action: string, ready: (state: State, tick: number) => boolean) {
    const signal = AbortSignal.timeout(45000);
    for (;;) {
      assert.deepEqual(errors, []);
      for (const [tick, a] of first) {
        const b = second.get(tick);
        if (!b || !ready(a.state, tick)) continue;
        assert.equal(a.slot, 0);
        assert.equal(b.slot, 1);
        assert.deepEqual(a.state, b.state, action);
        first.clear();
        second.clear();
        return tick;
      }
      try {
        await once(updates, "snapshot", { signal });
      } catch (cause) {
        throw new Error(`No shared snapshot for ${action}`, { cause });
      }
    }
  }
  /** Wait for a new command. Its direction follows the camera, so it shows how far the camera turned. */
  async function steer(page: Page, action: string, ready: (move: Move) => boolean) {
    const signal = AbortSignal.timeout(45000);
    latest.delete(page);
    for (;;) {
      const move = latest.get(page);
      if (move && ready(move)) return;
      try {
        await once(updates, "command", { signal });
      } catch (cause) {
        throw new Error(`No command for ${action}: ${JSON.stringify(move)}`, { cause });
      }
    }
  }
  /**
   * Check that a player stops after a release. A page sends a move for each snapshot while an input is held, and one
   * late move also gives an idle tick. So look at the moves and the states of the next ticks, never at older ones.
   */
  async function stopped(page: Page, action: string) {
    // Playwright can report a move that the page sent before the release only now. Receive it before the reset.
    await page.evaluate(() => {});
    latest.delete(page);
    first.clear();
    second.clear();
    const slot = page === desktop ? 0 : 1;
    const from = await shared(action, () => true);
    await shared(action, (s, tick) => tick > from + 10 && s.players[slot]?.motion === "idle");
    // The page has now handled those snapshots.
    await page.evaluate(() => {});
    assert.equal(latest.get(page), undefined, action);
  }
  const north = ({ x, z }: Move) => x === 0 && z === -100;
  await desktop.goto(url);
  await desktop.getByText(/Solo/).waitFor();
  await scene(desktop);
  await changeScreen(desktop, { width: 400, height: 300, deviceScaleFactor: 0.5 }, [200, 150]);
  await changeScreen(desktop, { width: 500, height: 400, deviceScaleFactor: 2 }, [750, 600]);
  await scene(desktop);
  await changeScreen(desktop, { width: 1100, height: 800, deviceScaleFactor: 0.5 }, [550, 400]);
  await phone.goto(url);
  await shared("join", () => true);
  await desktop.getByText("Collect the gems together").waitFor();
  const start = await scene(phone);
  await phone.locator("#in").tap();
  const near = await scene(phone, start);
  await phone.locator("#out").tap();
  await scene(phone, near);

  await desktop.keyboard.down("w");
  await shared("walk", s => s.players[0]?.motion === "walk" && s.players[0].z < 4);
  await desktop.keyboard.down("Shift");
  await shared("sprint", s => s.players[0]?.motion === "run");
  await desktop.keyboard.up("Shift");
  await desktop.keyboard.down("Meta");
  await stopped(desktop, "Command clears movement");
  await desktop.keyboard.up("Meta");
  await desktop.keyboard.up("w");
  await desktop.keyboard.press("Space");
  await shared("jump", s => s.players[0]?.motion === "jump" && s.players[0].y > 0.5);
  await shared("land", s => s.players[0]?.motion === "idle");

  const touch = await phone.context().newCDPSession(phone);
  const left = await phone.locator("[data-key=left]").boundingBox();
  assert(left);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: left.x + left.width / 2, y: left.y + left.height / 2 }],
  });
  await shared("touch walk", s => s.players[1]?.motion === "walk" && s.players[1].x < 1.4);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await phone.locator("[data-key=jump]").tap();
  await shared("touch jump", s => s.players[1]?.motion === "jump");
  await shared("touch land", s => s.players[1]?.motion === "idle");

  // A pinch zooms and does not turn. Then one thumb walks while the other looks.
  const up = await phone.locator("[data-key=up]").boundingBox();
  assert(up);
  const thumb = { id: 1, x: up.x + up.width / 2, y: up.y + up.height / 2 };
  const fingers = (apart: number) =>
    [-1, 1].map((side, id) => ({ id: id + 1, x: 195 + side * apart, y: 380 }));
  const apart = await scene(phone);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(30) });
  for (const distance of [60, 90, 110])
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(distance) });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await scene(phone, apart);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [thumb] });
  await steer(phone, "walk after a pinch", north);
  const look = { id: 2, x: 120, y: 380 };
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [thumb, look] });
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [thumb, { ...look, x: 270 }],
  });
  await steer(phone, "walk and look with two thumbs", ({ x }) => x > 50);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await stopped(phone, "both thumbs lift");

  // The desktop page hides the touch buttons. A simulated gamepad and the keyboard alone must still play.
  await fakeGamepad(desktop);
  const pad = (button: number, pressed: boolean) =>
    desktop.evaluate(([button, pressed]) => window.simwrenPad?.set(button, pressed), [
      button,
      pressed,
    ] as const);
  const tilt = (...axes: [number, number, number, number]) =>
    desktop.evaluate(axes => window.simwrenPad?.tilt(...axes), axes);
  await pad(0, true);
  await shared("gamepad jump", s => s.players[0]?.motion === "jump");
  await pad(0, false);
  await shared("gamepad land", s => s.players[0]?.motion === "idle");
  await tilt(0, -1, 0, 0);
  await steer(desktop, "gamepad walk", north);
  await pad(1, true);
  await steer(desktop, "gamepad sprint", ({ sprint }) => sprint);
  await pad(1, false);
  await tilt(0, -1, 1, 0);
  await steer(desktop, "gamepad look", ({ x }) => x > 30);
  await tilt(0, 0, 0, 0);
  await stopped(desktop, "gamepad stop");
  await desktop.keyboard.down("w");
  await desktop.keyboard.down("q");
  await steer(desktop, "keyboard look", ({ x }) => x < 0);
  await desktop.keyboard.up("q");
  await desktop.keyboard.up("w");
  await stopped(desktop, "keyboard stop");

  const before = await scene(desktop);
  await desktop.mouse.move(550, 400);
  await desktop.mouse.down();
  await desktop.mouse.move(740, 380, { steps: 3 });
  await desktop.mouse.up();
  const turned = await scene(desktop, before);
  await desktop.mouse.wheel(0, -240);
  const zoomed = await scene(desktop, turned);

  // After Escape, an old pointer must not take control of Follow again.
  await desktop.locator("#tour").click();
  await desktop.mouse.move(420, 400);
  await desktop.mouse.down();
  await desktop.keyboard.press("Escape");
  const restored = await scene(desktop);
  await desktop.mouse.move(690, 400, { steps: 3 });
  await desktop.mouse.up();
  const released = await scene(desktop);
  assert(released.filter((v, i) => v !== restored[i]).length < 150, "Tour retained a canvas drag");

  const forward = await scene(phone);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 90, y: 400 }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 280, y: 420 }] });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await scene(phone, forward);
  // Local views must survive another player's reconnect. A reload starts fresh.
  await desktop.locator("#view").click();
  const fixed = await scene(desktop, zoomed);
  await desktop.getByText("Fixed", { exact: true }).waitFor();
  await phone.locator("#tour").tap();
  await phone.getByText("Skip").waitFor();
  const leftRoom = once(updates, "solo", { signal: AbortSignal.timeout(45000) });
  await Promise.all([phone.reload(), leftRoom]);
  first.clear();
  second.clear();
  await shared("rejoin", () => true);
  await phone.getByText("Follow", { exact: true }).waitFor();
  await desktop.getByText("Fixed", { exact: true }).waitFor();
  async function checkFixed() {
    const frame = await scene(desktop);
    assert(frame.filter((v, i) => v !== fixed[i]).length < 150, "Fixed view changed");
  }
  await checkFixed();
  // Keep the tour open across slow software frames and partner actions.
  // The host and the phone still use real time.
  await desktop.evaluate(() => {
    const now = performance.now();
    Object.defineProperty(performance, "now", { configurable: true, value: () => now });
  });
  await desktop.locator("#tour").click();
  const prior = sent;
  await desktop.keyboard.down("w");
  await phone.locator("[data-key=jump]").tap();
  await shared(
    "partner can jump on tour",
    s => s.players[1]?.motion === "jump" && s.players[0]?.motion === "idle",
  );
  assert.equal(sent, prior);
  await desktop.getByText("Skip").click();
  await checkFixed();
  assert.equal(sent, prior);
  await desktop.keyboard.up("w");
  await desktop.getByText("Fixed", { exact: true }).waitFor();
  await desktop.locator("#view").click();
  await desktop.getByText("Orbit", { exact: true }).waitFor();
  await desktop.evaluate(async () => {
    const quarter = performance.now() + (Math.PI / 2 / 0.18) * 1000;
    Object.defineProperty(performance, "now", { configurable: true, value: () => quarter });
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
  // The tour forgets a held Shift key. The other Shift key must still start a sprint after it.
  await desktop.keyboard.down("ShiftLeft");
  await desktop.locator("#tour").click();
  await desktop.keyboard.press("Escape");
  await desktop.getByText("Tour", { exact: true }).waitFor();
  await desktop.keyboard.down("w");
  const moved = await shared("movement after interruption", s => s.players[0]?.motion === "walk");
  await desktop.keyboard.down("ShiftRight");
  await shared("sprint after interruption", s => s.players[0]?.motion === "run");
  for (const key of ["ShiftRight", "ShiftLeft", "w"]) await desktop.keyboard.up(key);
  const recorded = trace.snapshot();
  assert(recorded.steps.length >= moved);
  const command = recorded.steps[moved - 1]?.inputs[0];
  assert.equal(command?.x, -100);
  assert.equal(command?.z, 0);
  const replay = replayTrace(game, JSON.parse(JSON.stringify(recorded)), "1");
  assert(replay.ok && replay.ticks === recorded.steps.length);
  await phone.close();
  await desktop.getByText(/Solo/).waitFor();
  await scene(desktop);
  await checkCountdown(browser, url, "All gems found!", 25);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
