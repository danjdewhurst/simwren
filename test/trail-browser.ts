import assert from "node:assert/strict";
import { once } from "node:events";
import type { Page } from "playwright-core";
import { launchChrome } from "./chrome.ts";
import { trailHost } from "../examples/trail/serve.ts";
import { generate, type Site } from "../examples/terrain/landscape.ts";

declare global {
  interface Window {
    trailMetrics: {
      cold: number;
      peak: number;
      worst: number;
      stalls: number;
      resident: number[];
      players: Site[];
      slot: number;
      limit: number;
    };
  }
}
const map = generate(116);
const row = map.heights[0];
assert(row);
row[0] = 1.24;
row[1] = 2.24;
row[2] = 3.25;
const { server, rooms } = trailHost(map);
const browser = await launchChrome();
const errors: string[] = [];
async function position(page: Page, x: number, slot = 0) {
  await page.waitForFunction(([x, slot]) => window.trailMetrics.players[slot ?? 0]?.x === x, [x, slot]);
}
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port;
  for (const mode of ["stream", "eager", "fault"]) {
    const first = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const guest = await browser.newPage({ viewport: { width: 390, height: 844 } });
    for (const page of [first, guest]) {
      page.setDefaultTimeout(7000);
      page.on("pageerror", e => {
        errors.push(e.message);
        console.error(e.message);
      });
    }
    const requested = new Set<string>();
    first.on("request", req => requested.add(new URL(req.url()).pathname));
    let release = () => {};
    const delay = new Promise<void>(resolve => {
      release = resolve;
    });
    if (mode === "fault") {
      await first.route(
        "**/shade/27",
        async route => {
          await delay;
          await route.fulfill({ status: 404 });
        },
        { times: 1 },
      );
    }
    const url = base + (mode === "eager" ? "#eager" : mode === "fault" ? "#kib=150" : "");
    await Promise.all([first.goto(url), guest.goto(base)]);
    await first.getByText("Create room").click();
    const invite = await first.getByLabel("Invite code", { exact: true }).inputValue();
    await guest.locator("#invite").fill(invite);
    await guest.getByText("Join room").click();
    for (const page of [first, guest]) await page.waitForFunction(() => window.trailMetrics.cold > 0);
    if (mode === "fault") {
      const stalled = first.waitForRequest("**/shade/27");
      await first.keyboard.press("ArrowLeft");
      await stalled;
      await first.getByText("Wait for terrain, then retry").waitFor();
      release();
      await first.getByText("Retry tiles").waitFor();
      await first.keyboard.press("ArrowLeft");
      await first.waitForFunction(() => window.trailMetrics.resident.length === 1);
      await position(first, 64);
      await first.getByText("Retry tiles").click();
    }
    await first.waitForFunction(() => window.trailMetrics.resident.length === window.trailMetrics.limit);
    await guest.waitForFunction(() => window.trailMetrics.resident.length === window.trailMetrics.limit);
    const metrics = await first.evaluate(() => window.trailMetrics);
    const other = await guest.evaluate(() => window.trailMetrics);
    assert(!requested.has("/map.json"));
    assert(metrics.peak <= (mode === "fault" ? 150 : mode === "stream" ? 1200 : 3600) * 1024);
    for (const id of metrics.resident) {
      assert(requested.has("/ground/" + id));
      assert(requested.has("/shade/" + id));
    }
    if (mode !== "eager") assert(!requested.has("/ground/0"));
    assert.equal(other.slot, 1);
    assert.deepEqual(metrics.players, other.players);
    assert.equal(metrics.players.length, 2);
    assert.equal(metrics.players[1]?.x, 0);
    assert.equal(metrics.limit, mode === "eager" ? 48 : mode === "fault" ? 2 : 16);
    if (mode !== "eager") assert(!metrics.resident.includes(0));
    assert(!other.resident.includes(28));
    assert(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (mode === "stream" && process.env.TRAIL_SCREENSHOT)
      await first.screenshot({ path: process.env.TRAIL_SCREENSHOT });
    // The browser keeps its own shortcuts, and no step leaves the page.
    const taken = await first.evaluate(() => {
      const options = { key: "ArrowLeft", code: "ArrowLeft", bubbles: true, cancelable: true };
      return (["altKey", "ctrlKey", "metaKey"] as const).filter(
        modifier =>
          !document.body.dispatchEvent(new KeyboardEvent("keydown", { ...options, [modifier]: true })),
      );
    });
    assert.deepEqual(taken, []);
    await first.keyboard.press("ArrowLeft");
    await position(guest, 63);
    await guest.getByLabel("East").click();
    await position(first, 1, 1);
    await first.waitForFunction(() => window.trailMetrics.resident.length === window.trailMetrics.limit);
    const { cold, peak, worst, stalls } = await first.evaluate(() => window.trailMetrics);
    console.log({ mode, cold, peak, worst, stalls });
    if (mode === "stream") {
      await first.reload();
      await first.waitForFunction(() => window.trailMetrics.cold > 0);
      await position(first, 63);
      await position(first, 1, 1);
      assert.equal(await first.evaluate(() => window.trailMetrics.slot), 0);
      await first.waitForFunction(() => window.trailMetrics.resident.includes(28));
      await first.keyboard.press("ArrowRight");
      await position(guest, 64);
    }
    if (mode === "eager") {
      await position(guest, 1, 1);
      await guest.keyboard.press("ArrowRight");
      await guest.getByText("Trail blocked").waitFor();
      await guest.keyboard.press("ArrowLeft");
      await position(guest, 0, 1);
      // Lose the last input before the other player ends the match.
      await guest.evaluate(() => {
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function (data) {
          if (typeof data === "string" && JSON.parse(data).type === "input") {
            WebSocket.prototype.send = send;
            return;
          }
          send.call(this, data);
        };
      });
      await guest.keyboard.press("ArrowRight");
      await first.getByRole("button", { name: "Room options" }).click();
      await first.getByText("End match").click();
      await first.getByText("End for everyone").click();
      await first.getByText("Create room").click();
      const next = await first.getByLabel("Invite code", { exact: true }).inputValue();
      await guest.locator("#invite").fill(next);
      await guest.getByText("Join room").click();
      await guest.waitForFunction(() => window.trailMetrics.cold > 0);
      await guest.keyboard.press("ArrowRight");
      await position(first, 1, 1);
    }
    await first.close();
    await guest.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await rooms.stop();
  server.close();
}
