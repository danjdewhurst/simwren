import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { WebSocket } from "ws";
import { simulate } from "../src/game.ts";
import { walker } from "../examples/terrain/game.ts";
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
  await page.locator("#readout").filter({ hasText: "Height" }).waitFor();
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
  await page.mouse.click(box.x + 50, box.y + 50, { button: "right" });
  assert(await page.locator("#undo").isDisabled());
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
  const hosted = terrainHost(map);
  try {
    hosted.server.listen(0, "127.0.0.1");
    await once(hosted.server, "listening");
    const bound = hosted.server.address();
    assert(bound && typeof bound === "object");
    const peer = new WebSocket("ws://127.0.0.1:" + bound.port + "/play");
    const signal = AbortSignal.timeout(5000);
    const east = { x: 65, z: 48 };
    const expected = simulate(walker(map), [[east]]);
    const initial = walker(map).initial();
    const next = async () => JSON.parse((await once(peer, "message", { signal }))[0].toString()).state;
    assert.deepEqual(await next(), initial);
    peer.send(JSON.stringify(east));
    let actual = await next();
    while (actual.x !== east.x) {
      assert.deepEqual(actual, initial);
      actual = await next();
    }
    assert.deepEqual(actual, expected);
    assert((await page.innerText("#readout")).includes(expected.y.toFixed(2)));
  } finally {
    for (const client of hosted.sockets.clients) client.terminate();
    hosted.sockets.close();
    hosted.server.close();
  }
  if (process.env.TERRAIN_SCREENSHOT) await page.screenshot({ path: process.env.TERRAIN_SCREENSHOT });
  await click("Stop");
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      const data = await read.call(this);
      if (this.name === "slow.json") {
        document.body.dataset.pending = "true";
        await new Promise<void>(resolve =>
          window.addEventListener("resume-file", () => resolve(), { once: true }),
        );
      }
      return data;
    };
  });
  const upload = async (name: string, h: number) =>
    page.locator("#file").setInputFiles({
      name,
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ ...map, heights: map.heights.map(row => row.map(() => h)) })),
    });
  await upload("slow.json", 33);
  await page.waitForFunction(() => document.body.dataset.pending === "true");
  for (const h of [100, -100]) {
    await upload("fast.json", h);
    await page
      .locator("#readout")
      .filter({ hasText: h.toFixed(2) + " m" })
      .waitFor();
    const pixel = await page.evaluate(() =>
      Array.from(document.querySelector("canvas")?.getContext("2d")?.getImageData(6, 6, 1, 1).data ?? []),
    );
    assert(new Set(pixel.slice(0, 3)).size > 1);
  }
  await page.evaluate(() => window.dispatchEvent(new Event("resume-file")));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert((await page.innerText("#readout")).includes("-100.00 m"));
  await page.mouse.move(box.x + 50, box.y + 50);
  await page.mouse.down();
  await page.evaluate(() => document.getElementById("walk")?.click());
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.up();
  assert((await page.innerText("#readout")).includes("-100.00 m"));
  const check = page.waitForEvent("download");
  await click("Save map");
  const latest = parseLandscape(JSON.parse(await readFile(await (await check).path(), "utf8")));
  assert.equal(sample(latest, { x: 64, z: 48 }), -100);
  await click("Stop");
  await page.mouse.move(box.x + 50, box.y + 50);
  await page.mouse.down();
  await page.mouse.down({ button: "middle" });
  await page.mouse.up();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.up({ button: "middle" });
  assert((await page.innerText("#readout")).includes("-100.00 m"));
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
