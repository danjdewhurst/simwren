import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium, type Page } from "playwright-core";
import type { State } from "../examples/echo-valley/game.ts";
import { createValleyHost } from "../examples/echo-valley/serve.ts";
import type { Snapshot } from "../src/game.ts";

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

const { server, sockets } = createValleyHost();
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? process.env.CHROME_PATH,
  args: ["--enable-unsafe-swiftshader"],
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
  for (const page of [desktop, phone]) {
    page.setDefaultTimeout(30000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
  }

  const first = desktop.waitForEvent("websocket");
  await desktop.goto(url);
  await desktop.locator("#status").filter({ hasText: "Push the crate" }).waitFor();
  await desktop.locator("#roster").filter({ hasText: "Solo" }).waitFor();
  await scene(desktop);
  const second = phone.waitForEvent("websocket");
  await phone.goto(url);
  for (const page of [desktop, phone]) {
    await page.locator("#roster").filter({ hasText: "Duo" }).waitFor();
  }
  await scene(phone);
  const clients = await Promise.all([first, second]);
  async function movement(slot: number, motion: State["players"][number]["motion"]) {
    await Promise.all(
      clients.map(async (client, index) => {
        await client.waitForEvent("framereceived", {
          timeout: 30000,
          predicate: ({ payload }) => {
            const frame: Snapshot<State> = JSON.parse(String(payload));
            const player = frame.state.players[slot];
            return frame.slot === index && player?.motion === motion && player.z < 11;
          },
        });
      }),
    );
  }

  const audio = await desktop.context().newCDPSession(desktop);
  const nodes: string[] = [];
  audio.on("WebAudio.audioNodeCreated", ({ node }) => nodes.push(node.nodeType));
  await audio.send("WebAudio.enable");
  await desktop.locator("#audio").click();
  await desktop.locator('#audio[aria-pressed="true"]').waitFor();
  await desktop.keyboard.down("w");
  await movement(0, "walk");
  await desktop.keyboard.down("Shift");
  await movement(0, "run");
  await desktop.keyboard.up("Shift");
  await desktop.keyboard.up("w");
  await movement(0, "idle");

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

  assert.equal(nodes.filter(type => type === "StereoPanner").length, 3, nodes.join(", "));
  await phone.close();
  await desktop.locator("#roster").filter({ hasText: "Solo" }).waitFor();
  await scene(desktop);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
