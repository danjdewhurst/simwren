import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { createStudioHost } from "../examples/studio/serve.ts";
import { withGame } from "./studio-export.ts";

const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  args: ["--enable-unsafe-swiftshader"],
});
process.env.SIMWREN_PROFILE = "1";
const { server, sockets } = createStudioHost();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://127.0.0.1:" + address.port);
  await page.locator("#notice").filter({ hasText: "Ready" }).waitFor();
  await page.click("#test");
  await page.waitForTimeout(1300);
  const profiler = page.locator("#profiler");
  async function download() {
    const pending = page.waitForEvent("download");
    await profiler.getByText("Export JSON").click();
    const raw = readFileSync(await (await pending).path(), "utf8");
    const data = JSON.parse(raw);
    assert.equal(data.version, 1);
    const frames: import("../examples/studio/profile.ts").Sample[] = data.frames;
    assert(frames.length > 0 && frames.length <= 240);
    assert(frames.some(s => s.ticks > 0) && frames.some(s => s.calls > 0));
    return frames;
  }
  await profiler.getByText("Peak frame").click();
  if (process.env.SCREENSHOT) await page.screenshot({ path: "docs/assets/profile-after.png" });
  const local = await download();
  assert(local.every(s => !s.rx && !s.tx));
  await profiler.locator("select").selectOption("CPU");
  assert.equal(await profiler.locator("canvas").getAttribute("height"), "156");
  await profiler.getByText("Resume").click();
  await page.evaluate(() => {
    const until = performance.now() + 180;
    while (performance.now() < until) Math.sqrt(performance.now());
  });
  await page.waitForTimeout(500);
  assert((await download()).slice(local.length).some(s => s.frameMs >= 175));
  await page.evaluate(() => {
    for (let i = 0; i < 6; i++) document.getElementById("fit")?.click();
  });
  await page.waitForTimeout(500);
  const burst = Math.max(...(await download()).map(s => s.calls));
  assert(burst >= 6 * Math.min(...local.filter(s => s.calls > 0).map(s => s.calls)));
  console.log("Draw burst", burst);
  await page.click("#stop");
  assert.equal(await profiler.count(), 0);
  await page.locator("#join").evaluate(el => {
    if (el instanceof HTMLButtonElement) el.click();
  });
  await page.waitForTimeout(1600);
  assert((await download()).some(s => s.rx > 0 && s.ticks > 0));
  await page.click("#stop");
  const archive = page.waitForEvent("download");
  await page.click("#exportGame");
  await withGame(
    await (await archive).path(),
    async url => {
      await page.goto(url);
      await page.keyboard.down("d");
      await page.waitForTimeout(1800);
      const frames = await download();
      assert(frames.some(s => s.rx > 0 && s.ticks > 0));
      assert(frames.filter(s => s.tx > 0).length > 1);
      console.log("Peak bytes", Math.max(...frames.map(s => s.rx)), Math.max(...frames.map(s => s.tx)));
    },
    true,
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
