// Run from a generated game directory with the pilot files in place.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";

const server = spawn("./node_modules/.bin/simwren", ["dev", "--port", "0", "--json"], {
  stdio: ["ignore", "pipe", "inherit"],
});
const lines = createInterface({ input: server.stdout });
const errors = [];
let browser;
try {
  const [ready] = await once(lines, "line", { signal: AbortSignal.timeout(15000) });
  const { port } = JSON.parse(ready);
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  const url = "http://127.0.0.1:" + port + "/";
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });

  async function player(width, height, hasTouch) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch, serviceWorkers: "block" });
    page.setDefaultTimeout(4000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(url);
    assert.equal(page.url(), url);
    await page.getByTestId("slot").waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    return page;
  }

  const a = await player(1280, 800, false);
  await expectText(a, "phase", "waiting");
  await expectText(a, "slot", "0");
  const choice = a.getByTestId("north");
  if (await choice.isVisible() && await choice.isEnabled()) await choice.click();
  await expectText(a, "score", "0");
  const b = await player(390, 844, true);
  await expectText(b, "slot", "1");
  const both = (id, value) => Promise.all([a, b].map(page => expectText(page, id, value)));
  await both("phase", "playing");
  await b.getByTestId("north").tap();
  await a.getByTestId("east").click();
  await both("choice0", "Set: east");
  await both("choice1", "Set: north");
  await both("score", "0");
  const north = a.getByTestId("north");
  await north.evaluate(button => {
    let clicks = 0;
    button.addEventListener("click", () => { button.dataset.clicks = String(++clicks); });
  });
  await north.focus();
  await a.keyboard.down("Enter");
  await b.getByTestId("east").tap();
  await both("score", "1");
  await a.keyboard.down("Enter");
  await a.keyboard.up("Enter");
  assert.equal(await north.getAttribute("data-clicks"), "1");
  await b.getByTestId("west").tap();
  await both("choice1", "Set: west ✓");
  await both("choice0", "Set: —");
  await a.getByTestId("south").click();
  await both("score", "2");
  await b.getByTestId("south").tap();
  await a.getByTestId("east").click();
  await both("score", "3");
  await both("phase", "won");
  await b.close();
  await expectText(a, "phase", "waiting");
  await expectText(a, "score", "0");
  assert.deepEqual(errors, []);
  console.log("Beacon Link passed in two contexts.");
} finally {
  server.kill("SIGTERM");
  lines.close();
  await browser?.close();
}

function expectText(page, id, value) {
  const field = id.startsWith("choice") ? page.locator("#" + id) : page.getByTestId(id);
  return field.filter({ hasText: new RegExp("^\\s*" + value + "\\s*$") }).waitFor();
}
