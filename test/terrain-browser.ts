import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { terrainHost } from "../examples/terrain/serve.ts";
import { parseLandscape, sample } from "../examples/terrain/landscape.ts";
const { server, sockets } = terrainHost();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.goto("http://127.0.0.1:" + address.port);
  const box = await page.locator("canvas").boundingBox();
  assert(box);
  const click = (name: string) => page.getByRole("button", { name }).click();
  const stroke = async (name: string, points: number[][]) => {
    await click(name);
    for (const [i, p] of points.entries()) {
      const [x = 0, z = 0] = p;
      await page.mouse.move(box.x + ((x + 0.5) * box.width) / 129, box.y + ((z + 0.5) * box.height) / 97, {
        steps: i ? 5 : 1,
      });
      if (!i) await page.mouse.down();
    }
    await page.mouse.up();
  };
  await stroke("Forest", [
    [10, 24],
    [47, 19],
    [60, 32],
    [38, 36],
    [12, 29],
  ]);
  await stroke("Forest", [
    [77, 74],
    [91, 58],
    [105, 62],
    [80, 74],
  ]);
  await stroke("River", [
    [79, 0],
    [69, 19],
    [83, 31],
    [66, 33],
    [33, 57],
    [37, 76],
    [54, 96],
  ]);
  await stroke("Raise", [[64, 48]]);
  const download = page.waitForEvent("download");
  await click("Save map");
  const file = await (await download).path();
  const map = parseLandscape(JSON.parse(await readFile(file, "utf8")));
  assert.ok(map.cover.flat().includes("pine"));
  assert.ok(map.cover.flat().includes("river"));
  await click("Generate");
  await page.locator("#file").setInputFiles(file);
  await page.getByText("Map loaded.").waitFor();
  await click("Playtest");
  assert.ok((await page.innerText("#readout")).includes(sample(map, { x: 64, z: 48 }).toFixed(2)));
  await page.mouse.click(box.x + (65.5 * box.width) / 129, box.y + box.height / 2);
  await page.waitForFunction(() => document.getElementById("readout")?.textContent?.startsWith("X 65 "));
  if (process.env.TERRAIN_SCREENSHOT) await page.screenshot({ path: process.env.TERRAIN_SCREENSHOT });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
