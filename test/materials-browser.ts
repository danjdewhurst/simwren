import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { materialHost } from "../examples/materials/serve.ts";
import { parseGraph } from "../examples/materials/graph.ts";
const { server } = materialHost();
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  args: [
    "--enable-unsafe-swiftshader",
    "--enable-unsafe-webgpu",
    "--ignore-gpu-blocklist",
    "--use-gl=angle",
    "--use-angle=gl-egl",
  ],
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto("http://127.0.0.1:" + address.port);
  const canvas = page.locator("canvas");
  await canvas.waitFor();
  if (process.env.SIMWREN_SCREENSHOTS)
    await page.screenshot({ path: process.env.SIMWREN_SCREENSHOTS + "/materials-after.png" });
  const before = await canvas.screenshot();
  await page.selectOption("#to-normal", "colour");
  assert.match(await page.innerText("#status"), /Surface.normal/);
  assert(await page.isDisabled("#save"));
  assert.deepEqual(await canvas.screenshot(), before);
  await page.selectOption("#library", "Ripple water");
  await page.click("#undo");
  assert(await page.isDisabled("#save"));
  assert.deepEqual(await canvas.screenshot(), before);
  await page.click("#undo");
  await page.selectOption("#texture", "checker");
  assert(!(await canvas.screenshot()).equals(before));
  const stale = await page.context().newPage();
  await stale.goto(page.url());
  await stale.locator("canvas").waitFor();
  await page.fill("#name", "Test gloss");
  await page.click("#save");
  await page.getByText("Saved Test gloss").waitFor();
  await stale.fill("#name", "Second");
  await stale.click("#save");
  await stale.getByText(/Library changed/).waitFor();
  await stale.close();
  const saved = await canvas.screenshot();
  await page.selectOption("#to-roughness", "metalness");
  assert(!(await canvas.screenshot()).equals(saved));
  await page.reload();
  await canvas.waitFor();
  assert.equal(await page.inputValue("#name"), "Test gloss");
  assert.deepEqual(await canvas.screenshot(), saved);
  const download = page.waitForEvent("download");
  await page.click("#export");
  const path = await (await download).path();
  assert.equal(parseGraph(JSON.parse(await readFile(path, "utf8"))).texture, "checker");
  await page.selectOption("#library", "Ripple water");
  await page.click("#undo");
  assert.equal(await page.inputValue("#library"), "Test gloss");
  await page.selectOption("#library", "Ripple water");
  await page.selectOption("#mesh", "Plane");
  const water = await canvas.screenshot();
  assert(!(await canvas.screenshot()).equals(water));
  await page.click("#pause");
  await page.setInputFiles("#file", path);
  await page.waitForFunction(
    () => document.querySelector<HTMLSelectElement>("#texture")?.value === "checker",
  );
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  await page.selectOption("#mesh", "Sphere");
  assert.deepEqual(await canvas.screenshot(), saved);
  await page.selectOption("#renderer", "WebGPU");
  await page.waitForFunction(() => !document.querySelector("select#renderer:disabled"));
  const backend = await page.innerText("#backend");
  console.log(browser.version(), backend);
  assert.match(backend, /^WebGPU$|^WebGL 2 fallback$/);
  const other = await canvas.screenshot();
  const difference = await page.evaluate(
    async images => {
      const samples = await Promise.all(
        images.map(async data => {
          const img = new Image();
          img.src = "data:image/png;base64," + data;
          await img.decode();
          const context = document.createElement("canvas").getContext("2d");
          if (!context) throw new Error("2D unavailable");
          context.drawImage(img, 0, 0, 64, 64);
          return context.getImageData(0, 0, 64, 64).data;
        }),
      );
      const [a, b] = samples;
      if (!a || !b) throw new Error("Missing image");
      return a.reduce((sum, n, i) => sum + Math.abs(n - (b[i] ?? 0)), 0) / a.length;
    },
    [saved.toString("base64"), other.toString("base64")],
  );
  console.log("Mean channel difference", difference);
  assert(difference < 12);
  await page.setViewportSize({ width: 320, height: 640 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
  await page.reload();
  await canvas.waitFor();
  await page.selectOption("#renderer", "WebGPU");
  await page.locator("#backend").filter({ hasText: "WebGL 2 fallback" }).waitFor();
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      const text = await read.call(this);
      document.body.dataset.wait = "true";
      await new Promise<void>(resolve => window.addEventListener("release", () => resolve(), { once: true }));
      return text;
    };
  });
  await page.setInputFiles("#file", path);
  await page.waitForFunction(() => document.body.dataset.wait === "true");
  await page.selectOption("#library", "Ripple water");
  await page.evaluate(() => window.dispatchEvent(new Event("release")));
  assert.equal(await page.inputValue("#library"), "Ripple water");
  await page.setInputFiles("#file", {
    name: "large.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(16385),
  });
  await page.getByText(/exceeds 16 KiB/).waitFor();
  await page.evaluate(
    () =>
      new Promise<void>(ready => {
        void navigator.locks.request(
          "simwren.materials.v1",
          () =>
            new Promise<void>(release => {
              window.addEventListener("unlock", () => release(), { once: true });
              ready();
            }),
        );
      }),
  );
  await page.fill("#name", "Queued water");
  await page.click("#save");
  await page.selectOption("#library", "Polished teal");
  await page.evaluate(() => window.dispatchEvent(new Event("unlock")));
  await page.locator("#library option").filter({ hasText: "Queued water" }).waitFor({ state: "attached" });
  assert.equal(await page.inputValue("#library"), "Polished teal");
  await page.selectOption("#library", "Queued water");
  assert.equal(await page.inputValue("#to-normal"), "normal");
  const stored = await page.evaluate(() => {
    const key = "simwren.materials.v1";
    const data = JSON.parse(localStorage.getItem(key) ?? "");
    data.entries.unshift(["Invalid", {}]);
    const value = JSON.stringify(data);
    localStorage.setItem(key, value);
    return value;
  });
  await page.reload();
  await page.getByText(/Library unavailable/).waitFor();
  await page.click("#save");
  await page.getByText(/Cannot save safely/).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("simwren.materials.v1")), stored);
  await canvas.waitFor();
  await page.evaluate(() =>
    document.querySelector("canvas")?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext(),
  );
  await page.getByText(/Preview stopped/).waitFor();
  await page.selectOption("#renderer", "WebGPU");
  await canvas.waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
