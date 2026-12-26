import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import { puzzle } from "../../examples/studio/two-switch.ts";
import { withGame } from "../studio-export.ts";
import { downloadFrom, type StudioFixture } from "./fixture.ts";

export async function rejoin({ browser, open, serve, errors }: StudioFixture) {
  const editor = await open((await serve(puzzle)).port);
  const game = await downloadFrom(editor, "#exportGame");
  await withGame(await game.path(), async url => {
    const desktop = await browser.newPage();
    const mobile = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    for (const page of [desktop, mobile]) page.on("pageerror", e => errors.push(e.message));
    await mobile.addInitScript(() => {
      const Native = WebSocket;
      window.WebSocket = class extends Native {
        constructor(url: string | URL) {
          super(url);
          window.addEventListener("drop-test-socket", () => this.close(), { once: true });
        }
      };
    });
    await desktop.goto(url);
    await desktop.locator("#score").filter({ hasText: "P1" }).waitFor();
    await mobile.goto(url);
    await mobile.locator("#score").filter({ hasText: "P2" }).waitFor();
    await mobile.tap("#pause");
    await mobile.tap("#resume");
    // A network status event alone must not close a working socket.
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
    await mobile.close();
    await desktop.close();
  });
  await withGame(await game.path(), url => privateRoom(browser, url), false, "examples/studio/private.js");
}

/** Leave the page and return, for example to send the invite in another app. */
const switchTab = (page: Page) =>
  page.evaluate(() => {
    for (const hidden of [true, false]) {
      Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });

/** The pause dialog must not cover a dialog of the room. */
async function privateRoom(browser: Browser, url: string) {
  const [host, guest] = [await browser.newPage(), await browser.newPage()];
  for (const page of [host, guest]) await page.goto(url);
  const pause = host.locator("#break");
  await host.getByRole("button", { name: "Create room" }).waitFor();
  await switchTab(host);
  await host.getByRole("button", { name: "Create room" }).click();
  // The waiting room already shows the level.
  await host.locator("#score").filter({ hasText: "P1" }).waitFor();
  await switchTab(host);
  assert(await pause.isHidden());
  await host.getByRole("button", { name: "Copy code" }).click({ timeout: 5000 });
  await guest.locator("#invite").fill(await host.getByLabel("Invite code", { exact: true }).inputValue());
  await guest.getByRole("button", { name: "Join room" }).click();
  const options = host.getByRole("button", { name: "Room options" });
  await options.click();
  await switchTab(host);
  assert(await pause.isHidden());
  await host.getByRole("button", { name: "Back to game" }).click({ timeout: 5000 });
  await switchTab(host);
  assert(await pause.isVisible());
  await host.locator("#resume").click();
  for (const page of [host, guest]) await page.close();
}
