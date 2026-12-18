import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const routes = {
  platformer: "dwdwdwdd",
  rpg: "asaasaa",
  shooter: "fafafdddfdf",
  survival: "fscfscfscfsf",
};
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const root = mkdtempSync(join(tmpdir(), "simwren-export-"));
try {
  for (const [genre, route] of Object.entries(routes)) {
    const cwd = join(root, genre);
    execFileSync(process.execPath, ["dist/src/cli/bin.js", "create", cwd, "--template", genre]);
    execFileSync(
      "npm",
      [
        "install",
        "--offline",
        "--no-save",
        "--no-audit",
        "--ignore-scripts",
        resolve("node_modules/typescript"),
        resolve("node_modules/@types/node"),
      ],
      { cwd },
    );
    execFileSync("npm", ["run", "export"], { cwd });
    const file = join(root, genre + ".html");
    copyFileSync(join(cwd, "dist/play.html"), file);
    rmSync(cwd, { recursive: true });
    const page = await browser.newPage({
      offline: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
    });
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", request => {
      if (/^https?:/.test(request.url())) errors.push(request.url());
    });
    await page.clock.install();
    await page.goto(pathToFileURL(file).href);
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000));
    const status = page.locator("output");
    const first = await status.innerText();
    assert(!first.includes("Connecting"), errors.join("\n"));
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    for (const key of route) {
      await page.keyboard.press(key);
      await page.clock.runFor(350);
    }
    assert.match(await status.innerText(), /Victory!/);
    await page.locator("#reset").tap();
    await page.clock.runFor(150);
    assert.equal(await status.innerText(), first);
    await page.locator("nav button").last().tap();
    await page.clock.runFor(350);
    assert.notEqual(await status.innerText(), first);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(genre + " offline win and touch reset passed.");
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
