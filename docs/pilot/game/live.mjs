import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { chromium } from "playwright-core";

const dev = spawn("./node_modules/.bin/simwren", ["dev", "--port", "0", "--json"], {
  stdio: ["ignore", "pipe", "inherit"],
});
let browser;
try {
  const [line] = await once(createInterface({ input: dev.stdout }), "line", { signal: AbortSignal.timeout(15000) });
  const { port, ready } = JSON.parse(line);
  assert.equal(ready, true);
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const errors = [];
  async function keeper(slot, viewport, hasTouch) {
    const context = await browser.newContext({ viewport, hasTouch });
    const page = await context.newPage();
    page.setDefaultTimeout(4000);
    page.on("pageerror", e => errors.push(e.message));
    await page.goto("http://127.0.0.1:" + port);
    await has(page, "slot", String(slot));
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    return page;
  }
  async function has(page, id, value) {
    await page.waitForFunction(([id, value]) => document.getElementById(id).textContent === value, [id, value]);
  }
  const west = await keeper(0, {width: 390, height: 844}, true);
  await has(west, "phase", "waiting");
  assert.ok(await west.getByTestId("north").isDisabled());
  const east = await keeper(1, {width: 1200, height: 850}, false);
  const both = (id, value) => Promise.all([west, east].map(page => has(page, id, value)));
  await both("phase", "playing");
  await both("target0", "north");
  await both("target1", "east");
  await west.getByTestId("south").tap();
  await east.keyboard.press("ArrowRight");
  await both("choice0", "Set: south");
  await both("choice1", "Set: east ✓");
  await both("score", "0");
  await west.getByTestId("north").tap();
  await both("score", "1");
  await both("choice0", "Set: —");
  await both("choice1", "Set: —");
  await west.getByTestId("south").tap();
  await east.keyboard.press("w");
  await both("score", "2");
  await west.getByTestId("east").tap();
  await east.getByTestId("south").click();
  await both("score", "3");
  await both("phase", "won");
  await east.context().close();
  await has(west, "phase", "waiting");
  await has(west, "score", "0");
  await keeper(1, {width: 320, height: 660}, true);
  await has(west, "phase", "playing");
  await has(west, "score", "0");
  assert.deepEqual(errors, []);
  console.log("Two sessions passed. Wrong guess, correction, win, disconnect, rejoin.");
} finally {
  await browser?.close();
  dev.kill("SIGINT");
}
