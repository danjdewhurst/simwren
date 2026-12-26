import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { archives } from "../examples/marketplace/archives.ts";
import { launchChrome } from "./chrome.ts";
const browser = await launchChrome();
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors: Error[] = [];
  page.on("pageerror", e => errors.push(e));
  await page.context().route("**/*", route => {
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
  // The card shows the type and claims no engine version, because nothing keeps one correct.
  assert.equal(await page.locator("article small").textContent(), "Model");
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
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.evaluate(async () => {
    await new Promise<void>(ready => {
      void navigator.locks.request(
        "simwren:market:v1:summit",
        () =>
          new Promise<void>(release => {
            window.addEventListener("unlock", () => release(), { once: true });
            ready();
          }),
      );
    });
  });
  await button("Install").click();
  await page.waitForFunction(async () =>
    (await navigator.locks.query()).pending?.some(lock => lock.name === "simwren:market:v1:summit"),
  );
  await search.fill("peak");
  await other.evaluate(() => window.dispatchEvent(new Event("unlock")));
  await button("Update").waitFor();
  await button("Update").focus();
  await page.keyboard.down("Space");
  await other.evaluate(() => localStorage.removeItem("simwren:market:v1:summit"));
  await button("Install").waitFor();
  await page.keyboard.up("Space");
  assert.equal(await page.getByRole("status").textContent(), "");
  assert.ok(await page.evaluate(() => document.activeElement?.tagName !== "BUTTON"));
  assert.equal(await page.evaluate(() => localStorage.getItem("simwren:market:v1:summit")), null);
  await other.close();
  await page.evaluate(
    raw => localStorage.setItem("simwren:market:v1:legacy", raw),
    archives.get("legacy@1") ?? "",
  );
  await search.fill("legacy");
  assert.ok(await button("Withdrawn").isDisabled());
  assert.equal(await button("Save file").count(), 0);
  await button("Remove").click();
  await button("Remove").waitFor({ state: "hidden" });
  await page.evaluate(() => localStorage.setItem("simwren:market:v1:pulse", "altered"));
  await search.fill("pulse");
  assert.ok(await button("Conflict").isDisabled());
  assert.equal(await button("Save file").count(), 0);
  await button("Remove").click();
  await button("Install").waitFor();
  await page.locator("summary").click();
  await page.locator("pre").filter({ hasText: "function pulse" }).waitFor();
  const report = new URL((await page.getByRole("link").getAttribute("href")) ?? "");
  assert.equal(report.origin + report.pathname, "https://github.com/danjdewhurst/simwren/issues/new");
  assert.equal(report.searchParams.get("title"), "Asset report: pulse@1");
  assert.ok(report.searchParams.get("body")?.includes(await page.locator("code").innerText()));
  assert.ok(report.searchParams.get("body")?.includes("security/advisories/new"));
  await button("Install").click();
  const download = page.waitForEvent("download");
  await button("Save file").click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "pulse.ts.txt");
  assert.match(await readFile(await file.path(), "utf8"), /function pulse/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new Error("Blocked");
      },
    }),
  );
  await page.reload();
  await search.fill("pulse");
  assert.ok(await button("Install").isDisabled());
  await page.locator("summary").click();
  await page.locator("pre").filter({ hasText: "function pulse" }).waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
