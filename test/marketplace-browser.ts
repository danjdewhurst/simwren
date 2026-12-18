import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  const errors: Error[] = [];
  page.on("pageerror", e => errors.push(e));
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ path: "examples/marketplace/index.html" });
    if (/^\/dist\/examples\/marketplace\/(client|catalogue|library|archives)\.js$/.test(path))
      return route.fulfill({ path: path.slice(1) });
    return route.abort();
  });
  await page.goto("https://market.example/");
  const search = page.getByRole("searchbox");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await search.fill("amber");
  const select = page.getByRole("combobox");
  await select.selectOption("1");
  await button("Install").click();
  await button("Installed").waitFor();
  await page.reload();
  await search.fill("model");
  await button("Update").click();
  await button("Installed").waitFor();
  await select.selectOption("1");
  await button("Roll back").click();
  await button("Installed").waitFor();
  await button("Remove").click();
  await button("Install").waitFor();
  await search.fill("legacy");
  assert.ok(await button("Withdrawn").isDisabled());
  await search.fill("pulse");
  await page.locator("summary").click();
  assert.match(await page.locator("pre").innerText(), /function pulse/);
  assert.match((await page.getByRole("link").getAttribute("href")) ?? "", /pulse%401/);
  await button("Install").click();
  const download = page.waitForEvent("download");
  await button("Save file").click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "pulse.ts.txt");
  assert.match(await readFile(await file.path(), "utf8"), /function pulse/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
