import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { chromium, type Page } from "playwright-core";
import { sample } from "../examples/studio/sample.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { parseLevel } from "../src/level3d.ts";

async function exportLevel(page: Page) {
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "level.json");
  const bytes = await readFile(await file.path());
  return { bytes, level: parseLevel(JSON.parse(bytes.toString())) };
}

const { server, sockets } = createStudioHost();
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? process.env.CHROME_PATH,
  args: ["--enable-unsafe-swiftshader"],
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const errors: string[] = [];
  async function open(port: number) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    page.setDefaultTimeout(60000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(`http://127.0.0.1:${port}`);
    await page.locator("#notice").filter({ hasText: "Ready" }).waitFor();
    return page;
  }
  const page = await open(address.port);
  const model = page.locator('[data-tool="asset:tent"]');
  const choose = page.waitForEvent("filechooser");
  await page.locator("#obj").click();
  await (await choose).setFiles({
    name: "tent.obj",
    mimeType: "text/plain",
    buffer: Buffer.from("v 0 0 0\nv 1 0 0\nv 0 1 1\nf 1 2 3"),
  });
  await model.waitFor();
  assert.equal(await model.getAttribute("aria-pressed"), "true");
  await page.locator("canvas").click();
  assert.match(await page.locator("#selection").innerText(), /tent.*X 10\s+Z 8/);
  const height = page.locator("#height");
  await height.fill("1.5");
  await page.locator("#apply").click();
  await page.locator("#undo").click();
  await model.click();
  assert.equal(await height.inputValue(), "1");
  await page.locator("#redo").click();
  await model.click();
  assert.equal(await height.inputValue(), "1.5");

  const { bytes, level } = await exportLevel(page);
  assert.deepEqual(level.objects, [...sample.objects, { asset: "tent", x: 10, z: 8 }]);
  assert.equal(level.assets.at(-1)?.vertices.length, 9);
  assert.equal(level.assets.at(-1)?.height, 1.5);
  await page.locator("#reset").click();
  assert.equal(await model.count(), 0);
  const reopen = page.waitForEvent("filechooser");
  await page.locator("#open").click();
  await (await reopen).setFiles({ name: "level.json", mimeType: "application/json", buffer: bytes });
  await model.waitFor();
  assert.deepEqual((await exportLevel(page)).level, level);

  // The first gem lies directly north of player one.
  await page.locator("#test").click();
  const score = page.locator("#score");
  await score.filter({ hasText: "0 / 5 gems" }).waitFor();
  await page.keyboard.down("w");
  await score.filter({ hasText: "1 / 5 gems" }).waitFor();
  await page.keyboard.up("w");
  await page.keyboard.press("Escape");
  await model.waitFor();

  const second = await open(address.port);
  await page.locator("#join").click();
  await score.filter({ hasText: "P1 · 0 / 5 gems" }).waitFor();
  await second.locator("#join").click();
  const other = second.locator("#score");
  await other.filter({ hasText: "P2 · 0 / 5 gems" }).waitFor();
  await page.bringToFront();
  await page.keyboard.down("ArrowUp");
  await other.filter({ hasText: "P2 · 1 / 5 gems" }).waitFor();
  await page.keyboard.up("ArrowUp");
  await score.filter({ hasText: "P1 · 1 / 5 gems" }).waitFor();
  await page.locator("#stop").click();
  await model.waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
