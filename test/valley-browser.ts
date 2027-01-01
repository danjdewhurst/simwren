import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { Page } from "playwright-core";
import { changeScreen, launchChrome } from "./chrome.ts";
import { checkCountdown } from "./countdown.ts";
import { fakeGamepad } from "./input-browser.ts";
import type { State } from "../examples/echo-valley/game.ts";
import { createValleyHost } from "../examples/echo-valley/serve.ts";
import type { Snapshot } from "../src/game.ts";
import { recordTones, tones } from "./tone-browser.ts";

async function scene(page: Page) {
  // Sample the canvas inside a frame before WebGL clears the drawing buffer.
  await page.waitForFunction(() => {
    const canvas = document.querySelector("canvas");
    if (!canvas?.getContext("webgl2")) return false;
    const preview = document.createElement("canvas").getContext("2d");
    if (!preview) return false;
    preview.drawImage(canvas, 0, 0, 32, 24);
    return new Set(new Uint32Array(preview.getImageData(0, 0, 32, 24).data.buffer)).size >= 16;
  });
}

/** Record what the client draws, beside the snapshots that it receives. */
async function recordView(page: Page, url: string) {
  // Wrap the scene module, so the test sees the view of each frame and the real scene still draws it.
  const wrapper = `
    import { createScene as create } from "/scene.js?real";
    window.drawn = [];
    export async function createScene(canvas) {
      const scene = await create(canvas);
      return {
        ...scene,
        draw(state, slot, connected) {
          window.drawn.push(state);
          if (!window.light) scene.draw(state, slot, connected);
        },
      };
    }`;
  await page.route("**/scene.js", route => route.fulfill({ contentType: "text/javascript", body: wrapper }));
  await page.route("**/scene.js?real", async route =>
    route.fulfill({ response: await route.fetch({ url: `${url}/scene.js` }) }),
  );
  const pose = ({ players, animal }: State) => [...players.flatMap(({ x, z }) => [x, z]), animal.x];
  const received: number[][] = [];
  page.on("websocket", socket =>
    socket.on("framereceived", ({ payload }) => {
      received.push(pose((JSON.parse(String(payload)) as Snapshot<State>).state));
    }),
  );
  /** Count the drawn poses that no snapshot holds. Each must lie between two neighbours without a jump. */
  return async function blended() {
    const drawn = (await page.evaluate(() => window.drawn)).map(pose);
    assert(drawn.length > 0);
    const exact = new Set(received.map(String));
    const between = drawn.filter(view => !exact.has(String(view)));
    for (const view of between) {
      const near = received.some((to, i) => {
        const from = received[i - 1];
        return from?.every((a, axis) => {
          const b = to[axis] ?? 0;
          const at = view[axis] ?? Number.NaN;
          return Math.abs(b - a) <= 2 && at >= Math.min(a, b) - 1e-9 && at <= Math.max(a, b) + 1e-9;
        });
      });
      assert(near, `drew ${view} away from every pair of snapshots`);
    }
    // The bird moves all the time, so count the frames that moved a fox apart from it.
    const foxes = new Set(received.map(view => String(view.slice(0, -1))));
    const moved = between.filter(view => !foxes.has(String(view.slice(0, -1))));
    return { all: between.length, foxes: moved.length };
  };
}

declare global {
  interface Window {
    drawn: State[];
    /** Skip WebGL. Software rendering draws so few frames that a fox rarely moves between two of them. */
    light: boolean;
    channels: StereoPannerNode[];
    delayedAudio: AudioContext;
  }
}

const { server, sockets } = createValleyHost();
const browser = await launchChrome({
  args: ["--enable-unsafe-swiftshader"],
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  const desktop = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const errors: string[] = [];
  for (const page of [desktop, phone]) {
    page.setDefaultTimeout(30000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
  }

  const smooth = await recordView(desktop, url);
  const still = await recordView(phone, url);
  await desktop.addInitScript(recordTones);
  const first = desktop.waitForEvent("websocket");
  const model = new EventEmitter();
  const ready = once(model, "ready");
  await desktop.route("**/fox.glb", async route => {
    await ready;
    await route.continue();
  });
  await desktop.goto(url, { waitUntil: "domcontentloaded" });
  assert(await desktop.locator("#audio").isDisabled());
  model.emit("ready");
  await desktop.locator("#status").filter({ hasText: "Push the crate" }).waitFor();
  await desktop.locator("#roster").filter({ hasText: "Solo" }).waitFor();
  await scene(desktop);
  // Follow a new pixel ratio, then one above the limit of 1.5.
  await changeScreen(desktop, { width: 800, height: 600, deviceScaleFactor: 1.25 }, [1000, 750]);
  await changeScreen(desktop, { width: 600, height: 400, deviceScaleFactor: 2 }, [900, 600]);
  await scene(desktop);
  await changeScreen(desktop, { width: 1100, height: 800, deviceScaleFactor: 1 }, [1100, 800]);
  const second = phone.waitForEvent("websocket");
  await phone.goto(url);
  for (const page of [desktop, phone]) {
    await page.locator("#roster").filter({ hasText: "Duo" }).waitFor();
  }
  await scene(phone);
  const clients = await Promise.all([first, second]);
  const updates = new EventEmitter();
  function monitor(client: (typeof clients)[number], index: number) {
    const seen = new Map<number, State>();
    client.on("framereceived", ({ payload }) => {
      const frame: Snapshot<State> = JSON.parse(String(payload));
      if (frame.slot !== index || frame.tick === undefined || !frame.connected.every(Boolean)) return;
      seen.set(frame.tick, frame.state);
      updates.emit("frame");
    });
    return seen;
  }
  const frames = [monitor(clients[0], 0), monitor(clients[1], 1)] as const;
  async function movement(slot: number, motion: State["players"][number]["motion"]) {
    const signal = AbortSignal.timeout(30000);
    for (;;) {
      for (const [tick, state] of frames[0]) {
        const other = frames[1].get(tick);
        const player = state.players[slot];
        if (!other || player?.motion !== motion || player.z >= 11) continue;
        assert.deepEqual(state, other, `slot ${slot} ${motion} at tick ${tick}`);
        for (const seen of frames) seen.clear();
        return;
      }
      await once(updates, "frame", { signal });
    }
  }

  // Keep references to the real Web Audio nodes for pan and shutdown checks.
  await desktop.evaluate(() => {
    const create = AudioContext.prototype.createStereoPanner;
    const channels: StereoPannerNode[] = [];
    AudioContext.prototype.createStereoPanner = function () {
      const node = create.call(this);
      channels.push(node);
      return node;
    };
    Object.assign(window, { channels });
  });
  await desktop.locator("#audio").click();
  await desktop.locator('#audio[aria-pressed="true"]').waitFor();
  await desktop.waitForFunction(
    () => window.channels.length === 3 && (window.channels[0]?.pan.value ?? 0) < 0,
  );
  const calls = (await tones(desktop)).slice(0, 2);
  const start = calls[0]?.at ?? 0;
  assert.deepEqual(calls, [
    { from: 900, to: 1550, seconds: 0.22, volume: 0.18, at: start },
    { from: 1350, to: 850, seconds: 0.3, volume: 0.15, at: start + 0.19 },
  ]);
  await desktop.mouse.move(550, 400);
  await desktop.mouse.down();
  await desktop.mouse.move(290, 400);
  await desktop.mouse.up();
  await desktop.waitForFunction(() => (window.channels[0]?.pan.value ?? 0) > 0.8);
  await desktop.mouse.move(290, 400);
  await desktop.mouse.down();
  await desktop.mouse.move(550, 400);
  await desktop.mouse.up();
  await desktop.evaluate(() => {
    window.light = true;
  });
  await desktop.keyboard.down("w");
  await movement(0, "walk");
  await desktop.keyboard.down("Shift");
  await movement(0, "run");
  // Keep running until a frame plays a footstep.
  await desktop.waitForFunction(() =>
    window.tones.some(step => step.from === 195 && step.to === 65 && step.seconds === 0.14),
  );
  await desktop.keyboard.up("Shift");
  await desktop.keyboard.up("w");
  await movement(0, "idle");
  await desktop.evaluate(() => {
    window.light = false;
  });

  // A simulated stick walks and stops too.
  await fakeGamepad(desktop);
  await desktop.evaluate(() => window.simwrenPad?.tilt(0.3, -0.6));
  await movement(0, "walk");
  await desktop.evaluate(() => window.simwrenPad?.set(1, true));
  await movement(0, "run");
  await desktop.evaluate(() => window.simwrenPad?.set(1, false));
  await desktop.evaluate(() => window.simwrenPad?.tilt(0, 0));
  await movement(0, "idle");
  // The right stick turns the camera, so the bird call moves from the left to the right.
  await desktop.waitForFunction(() => (window.channels[0]?.pan.value ?? 0) < 0);
  await desktop.evaluate(() => window.simwrenPad?.tilt(0, 0, -1, 0));
  await desktop.waitForFunction(() => (window.channels[0]?.pan.value ?? 0) > 0.5);
  await desktop.evaluate(() => window.simwrenPad?.tilt(0, 0));

  const touch = await phone.context().newCDPSession(phone);
  async function button(key: string, id: number) {
    const box = await phone.locator(`[data-key=${key}]`).boundingBox();
    assert(box);
    return { id, x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }
  const up = await button("up", 1);
  const sprint = await button("sprint", 2);
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [up] });
  await movement(1, "walk");
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [up, sprint] });
  await movement(1, "run");
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await movement(1, "idle");
  await desktop.locator("#audio").click();
  await desktop.locator('#audio[aria-pressed="false"]').waitFor();

  await desktop.waitForFunction(() => window.channels[0]?.context.state === "closed");
  // Reduced motion draws only the room's own positions.
  assert.equal((await still()).all, 0);
  await phone.close();
  await desktop.locator("#roster").filter({ hasText: "Solo" }).waitFor();
  await scene(desktop);
  // The desktop also drew between snapshots, but not between the old match and the new one.
  assert((await smooth()).foxes > 0);
  // A failure after the forest starts must close the context and offer another try.
  await desktop.evaluate(() => {
    const create = AudioContext.prototype.createStereoPanner;
    AudioContext.prototype.createStereoPanner = function () {
      AudioContext.prototype.createStereoPanner = create;
      window.delayedAudio = this;
      throw new Error("No panner");
    };
  });
  await desktop.locator("#audio").click();
  await desktop.locator("#audio").filter({ hasText: "Retry sound" }).waitFor();
  await desktop.waitForFunction(() => window.delayedAudio.state === "closed");
  assert.equal(await desktop.locator("#audio").getAttribute("aria-pressed"), "false");
  await desktop.locator("#audio").click();
  await desktop.locator("#audio").filter({ hasText: "Sound on" }).waitFor();
  assert.equal(await desktop.evaluate(() => window.channels.length), 6);
  await desktop.locator("#audio").click();
  await desktop.locator("#audio").filter({ hasText: "Sound off" }).waitFor();
  // Hold each start. Chromium starts a context during a real click, so suspend it. The first one times out.
  await desktop.evaluate(() => {
    AudioContext.prototype.resume = function () {
      window.delayedAudio = this;
      void this.suspend();
      return new Promise<void>(resolve => {
        window.addEventListener("finish-resume", () => resolve(), { once: true });
      });
    };
  });
  await desktop.locator("#audio").click();
  await desktop.locator("#audio").filter({ hasText: "Retry sound" }).waitFor();
  await desktop.waitForFunction(() => window.delayedAudio.state === "closed");
  // Disconnect during or after the second start. A late resume must not turn sound on.
  await desktop.locator("#audio").click();
  for (const client of sockets.clients) client.close();
  await desktop.locator("#status").filter({ hasText: "Disconnected" }).waitFor();
  await desktop.waitForFunction(() => window.delayedAudio.state === "closed");
  await desktop.evaluate(() => {
    window.dispatchEvent(new Event("finish-resume"));
  });
  assert(await desktop.locator("#audio").isDisabled());
  assert.equal(await desktop.evaluate(() => window.channels.length), 6);
  assert.equal(await desktop.locator("#audio").getAttribute("aria-pressed"), "false");
  assert.equal(await desktop.locator("#audio").textContent(), "Sound off");
  // The last view stays on screen when the window changes after a disconnect.
  await changeScreen(desktop, { width: 900, height: 700, deviceScaleFactor: 1 }, [900, 700]);
  const picture = await desktop.screenshot({ clip: { x: 350, y: 250, width: 200, height: 200 } });
  const colours = await desktop.evaluate(async data => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const preview = document.createElement("canvas").getContext("2d");
    preview?.drawImage(image, 0, 0, 32, 32);
    return new Set(new Uint32Array(preview?.getImageData(0, 0, 32, 32).data.buffer ?? [])).size;
  }, picture.toString("base64"));
  assert(colours >= 16, `${colours} colours`);
  await checkCountdown(browser, url, "Both birds safe!", 20);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
