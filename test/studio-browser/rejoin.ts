import assert from "node:assert/strict";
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
}
