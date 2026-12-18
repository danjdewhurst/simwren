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
  // Roll the buffer once between a paint and slider selection.
  const history = await page.evaluate(async () => {
    const { timeline } = await import(location.origin + "/timeline.js");
    const raf = window.requestAnimationFrame;
    const clock = performance.now;
    let now = 0;
    let frame: FrameRequestCallback = () => {};
    window.requestAnimationFrame = fn => {
      frame = fn;
      return 0;
    };
    performance.now = () => now;
    const profile = timeline({ observeRender() {} }, true);
    try {
      for (let i = 0; i < 241; i++) {
        now += i === 239 ? 200 : 1;
        profile.traffic("rx", i === 0 ? 1000 : 0);
        frame(now);
      }
      const root = document.querySelector("#profiler")?.shadowRoot;
      const slider = root?.querySelector("input");
      if (!slider) throw new Error("Missing slider");
      const context = root?.querySelector("canvas")?.getContext("2d");
      if (!context) throw new Error("Missing canvas");
      const labels: string[] = [];
      context.fillText = text => labels.push(text);
      slider.value = "0";
      slider.dispatchEvent(new Event("input"));
      const resume = root?.querySelector<HTMLButtonElement>("button:nth-of-type(2)");
      resume?.click();
      const chart = root?.querySelector("canvas");
      if (!chart) throw new Error("Missing chart");
      const box = chart.getBoundingClientRect();
      chart.dispatchEvent(
        new PointerEvent("pointerdown", { clientX: box.left + 120, clientY: box.top + 10 }),
      );
      if (resume?.textContent !== "Resume") throw new Error("Pointer press did not freeze the chart");
      profile.end();
      const stopped = root?.querySelector("button:disabled");
      const canvas = root?.querySelector("canvas");
      if (!canvas || !stopped) throw new Error("Capture did not stop");
      return labels.includes("1000");
    } finally {
      profile.close();
      window.requestAnimationFrame = raf;
      performance.now = clock;
    }
  });
  assert(history);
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
  await page.setViewportSize({ width: 390, height: 844 });
  await profiler.getByText("Hide profiler").click();
  assert(await profiler.locator("canvas").isHidden());
  await profiler.getByText("Show profiler").click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await profiler.locator("input").evaluate(el => {
    let leaked = false;
    const watch = () => {
      leaked = true;
    };
    window.addEventListener("keydown", watch);
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, composed: true }));
    window.removeEventListener("keydown", watch);
    if (leaked) throw new Error("Slider moved the player");
  });
  await profiler.locator("select").selectOption("CPU");
  assert.equal(await profiler.locator("canvas").getAttribute("height"), "156");
  await profiler.getByText("Resume").click();
  await page.evaluate(
    () =>
      new Promise<void>(resolve =>
        requestAnimationFrame(() => {
          const until = performance.now() + 180;
          while (performance.now() < until) Math.sqrt(performance.now());
          requestAnimationFrame(() => {
            const pause = document
              .querySelector("#profiler")
              ?.shadowRoot?.querySelector<HTMLButtonElement>("button:nth-of-type(2)");
            if (pause?.textContent === "Pause") pause.click();
            resolve();
          });
        }),
      ),
  );
  assert(((await download()).at(-1)?.frameMs ?? 0) >= 175);
  await profiler.getByText("Resume").click();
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
      await page.setViewportSize({ width: 390, height: 844 });
      await profiler.getByText("Hide profiler").click();
      await page.locator('[data-dir="d"]').click({ trial: true });
      await profiler.getByText("Show profiler").click();
      await page.setViewportSize({ width: 1280, height: 800 });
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
