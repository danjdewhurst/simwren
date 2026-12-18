import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { createStudioHost } from "../examples/studio/serve.ts";
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  args: ["--enable-unsafe-swiftshader"],
});
try {
  for (const profile of [false, true, true, false]) {
    process.env.SIMWREN_PROFILE = profile ? "1" : "0";
    const { server, sockets } = createStudioHost();
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address === "object");
      await page.goto("http://127.0.0.1:" + address.port);
      await page.locator("#notice").filter({ hasText: "Ready" }).waitFor();
      await page.click("#test");
      assert.equal(await page.locator("#profiler").count(), Number(profile));
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      async function task() {
        const metrics = await cdp.send("Performance.getMetrics");
        const duration = metrics.metrics.find(m => m.name === "TaskDuration");
        assert(duration);
        return duration.value * 1000;
      }
      const run = (count: number) =>
        page.evaluate(async n => {
          const start = performance.now();
          for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
          return (performance.now() - start) / n;
        }, count);
      await run(10);
      const start = await task();
      const frameMs = await run(40);
      console.log({ profile, frameMs, taskMs: ((await task()) - start) / 40 });
    } finally {
      await page.close();
      sockets.close();
      server.close();
    }
  }
} finally {
  await browser.close();
}
