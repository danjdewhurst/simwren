// Exercise the actual APK modules in Chromium. Android's Java shell still needs a device test.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { withGame } from "./studio-export.ts";

const [linux, apk] = process.argv.slice(2);
if (!linux || !apk) throw new Error("Pass the Two switches linux.tar.gz and APK");
const dir = mkdtempSync(join(tmpdir(), "platform-test-"));
try {
  execFileSync("unzip", ["-q", apk, "assets/*", "-d", dir]);
  execFileSync("tar", ["-xzf", linux, "-C", dir]);
  const archive = join(dir, "game.tar");
  execFileSync("tar", ["-cf", archive, "-C", join(dir, "game"), "."]);
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ["--enable-unsafe-swiftshader"],
  });
  try {
    await withGame(
      archive,
      async url => {
        const desktop = await browser.newPage();
        const mobile = await browser.newPage({
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          isMobile: true,
        });
        const errors: string[] = [];
        for (const page of [desktop, mobile]) page.on("pageerror", e => errors.push(e.message));
        await mobile.route("https://player.invalid/**", route => {
          const path = new URL(route.request().url()).pathname;
          return route.fulfill({ path: join(dir, "assets", path === "/" ? "index.html" : path) });
        });
        const start = performance.now();
        await mobile.addInitScript(() => {
          const Native = WebSocket;
          window.WebSocket = class extends Native {
            constructor(url: string | URL) {
              super(url);
              window.addEventListener("drop-test-socket", () => this.close(), { once: true });
            }
          };
        });
        await mobile.goto("https://player.invalid/");
        await mobile.locator("#score").filter({ hasText: "P1" }).waitFor({ timeout: 10000 });
        console.log("APK assets, first score (ms)", Math.round(performance.now() - start));
        await mobile.tap("#pause");
        await mobile.getByText(/Offline game paused/).waitFor();
        await mobile.tap("#resume");
        // Pause inside an outstanding draw. Only the next active frame may consume a command.
        const frames = await mobile.evaluate(async () => {
          const path = "/examples/studio/platform/mobile.js";
          const { connect } = await import(path);
          return new Promise<number[][]>((resolve, reject) => {
            const seen: number[][] = [];
            const deadline = setTimeout(() => reject(new Error("Offline game did not resume")), 5000);
            const room = connect(
              async ({ tick, state }: { tick: number; state: { players: [{ x: number }] } }) => {
                seen.push([tick, state.players[0].x]);
                if (seen.length === 1) {
                  room.send({ x: 1, z: 0 });
                  document.querySelector<HTMLButtonElement>("#pause")?.click();
                  setTimeout(() => document.querySelector<HTMLButtonElement>("#resume")?.click(), 150);
                }
                if (seen.length === 3) {
                  clearTimeout(deadline);
                  resolve(seen);
                }
              },
              reject,
            );
          });
        });
        assert.deepEqual(frames, [
          [0, 2],
          [0, 2],
          [1, 2],
        ]);
        await desktop.goto(url);
        await desktop.locator("#score").filter({ hasText: "P1" }).waitFor();
        await mobile.tap("#pause");
        await mobile.tap("#mode");
        await mobile.locator("#score").filter({ hasText: "P2" }).waitFor();
        await mobile.evaluate(() => dispatchEvent(new Event("offline")));
        const right = await mobile.getByLabel("Right", { exact: true }).boundingBox();
        assert(right);
        const session = await mobile.context().newCDPSession(mobile);
        await session.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: right.x + 10, y: right.y + 10 }],
        });
        await desktop.keyboard.down("ArrowRight");
        for (const page of [desktop, mobile])
          await page.locator("#score").filter({ hasText: "Level complete!" }).waitFor({ timeout: 10000 });
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await desktop.keyboard.up("ArrowRight");
        await mobile.evaluate(() => dispatchEvent(new Event("drop-test-socket")));
        await mobile.getByRole("button", { name: "Rejoin" }).click({ timeout: 5000 });
        await mobile.locator("#score").filter({ hasText: "P2" }).waitFor();
        assert.deepEqual(errors, []);
      },
      false,
      3185,
    );
  } finally {
    await browser.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
