import { once } from "node:events";
import { createStudioHost } from "../examples/studio/serve.ts";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { merge, identify, serialize } from "../examples/studio/history.ts";
import { report } from "../examples/studio/revision-report.ts";
import { sample } from "../examples/studio/sample.ts";

const before = identify(sample),
  after = structuredClone(before);
const tree = after.levels[0]?.objects[0];
assert(tree);
tree.x = 4;
tree.z = 6;
tree.rotation = 90;
const asset = after.assets[0];
assert(asset);
asset.color = "#2670a8";
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const cwd = mkdtempSync(join(tmpdir(), "history-"));
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, offline: true });
  writeFileSync(join(cwd, "main.json"), serialize(before));
  writeFileSync(join(cwd, "orchard.json"), serialize(after));
  const diff = spawnSync("git", ["diff", "--no-index", "--no-color", "main.json", "orchard.json"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(diff.status, 1);
  await page.setContent('<pre style="margin:32px;font:16px/1.5 monospace"></pre>');
  await page.locator("pre").evaluate((pre, text) => {
    pre.textContent = text;
  }, diff.stdout);
  if (process.env.SCREENSHOT) await page.screenshot({ path: "docs/assets/history-before.png" });
  await page.setContent(report(before, after, "main", "orchard"));
  assert.equal(await page.locator("svg").count(), 2);
  assert.equal(await page.locator("circle").count(), 2);
  assert.equal(await page.locator('g[transform*="rotate(-90)"]').count(), 1);
  assert.equal(await page.locator("tbody tr").count(), 2);
  if (process.env.SCREENSHOT) await page.screenshot({ path: "docs/assets/history-after.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const { server, sockets } = createStudioHost(before);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const studio = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await studio.goto("http://127.0.0.1:" + address.port);
    await studio.locator("#notice").filter({ hasText: "Ready" }).waitFor();
    await studio.locator("#logic button").first().click();
    await studio.fill("#scale", "0.75");
    await studio.click("#saveObject");
    const download = studio.waitForEvent("download");
    await studio.click("#saveProject");
    const edited = identify(JSON.parse(readFileSync(await (await download).path(), "utf8")));
    const changed = edited.levels[0]?.objects.find(o => o.scale === 0.75);
    const deleted = structuredClone(before);
    const scene = deleted.levels[0];
    assert(scene && changed?.objectId && scene.objects.some(o => o.objectId === changed.objectId));
    scene.objects = scene.objects.filter(o => o.objectId !== changed.objectId);
    assert.throws(() => merge(before, edited, deleted), /Conflicts/);
    await studio.close();
  } finally {
    sockets.close();
    server.close();
  }
} finally {
  await browser.close();
  rmSync(cwd, { recursive: true, force: true });
}
