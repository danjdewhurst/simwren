import assert from "node:assert/strict";
import { listenHost } from "../../src/server/listen.ts";
import { readFile } from "node:fs/promises";
import type { Browser, Page } from "playwright-core";
import { createStudioHost } from "../../examples/studio/serve.ts";
import { parseLevel } from "../../src/level3d.ts";

export async function downloadFrom(page: Page, selector: string) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(selector).click()]);
  return file;
}

export async function exportLevel(page: Page) {
  const file = await downloadFrom(page, "#export");
  assert.equal(file.suggestedFilename(), "level.json");
  const bytes = await readFile(await file.path());
  return { bytes, level: parseLevel(JSON.parse(bytes.toString())) };
}

export async function trackParticles(page: Page) {
  await page.evaluate(async () => {
    const { InstancedMesh } = await import("three");
    const original = InstancedMesh.prototype.dispose;
    document.body.dataset.released = "0";
    InstancedMesh.prototype.dispose = function () {
      document.body.dataset.released = String(Number(document.body.dataset.released) + 1);
      return original.call(this);
    };
  });
}

export function serveStudio(input?: unknown, port = 0) {
  return listenHost(createStudioHost(input), port, "127.0.0.1");
}

export interface StudioFixture {
  browser: Browser;
  errors: string[];
  port: number;
  open(port?: number): Promise<Page>;
  serve: typeof serveStudio;
  closeHost(): Promise<void>;
}

/** Suites run serially. Each owns every context and Studio host it creates. */
export async function runSuite(browser: Browser, check: (fixture: StudioFixture) => Promise<void>) {
  const hosts = new Set<Awaited<ReturnType<typeof serveStudio>>>();
  async function start(input?: unknown, port?: number) {
    const host = await serveStudio(input, port);
    hosts.add(host);
    return host;
  }
  const primary = await start();
  const errors: string[] = [];
  async function open(port = primary.port) {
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

  try {
    await check({
      browser,
      errors,
      port: primary.port,
      open,
      serve: start,
      async closeHost() {
        if (hosts.delete(primary)) await primary.close();
      },
    });
    assert.deepEqual(errors, []);
  } finally {
    try {
      await Promise.all(browser.contexts().map(context => context.close()));
    } finally {
      await Promise.all([...hosts].map(host => host.close()));
    }
  }
}
