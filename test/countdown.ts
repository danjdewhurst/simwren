import assert from "node:assert/strict";
import type { Browser } from "playwright-core";

/** Check that a won match counts down on the page, but not in the status line that a screen reader says. */
export async function checkCountdown(browser: Browser, url: string, message: string, ticksPerSecond: number) {
  const page = await browser.newPage();
  let seconds = 7;
  await page.routeWebSocket("**/play", socket => {
    const host = socket.connectToServer();
    host.onMessage(text => {
      const snapshot = JSON.parse(String(text));
      Object.assign(snapshot.state, { won: true, resetIn: seconds * ticksPerSecond });
      socket.send(JSON.stringify(snapshot));
    });
  });
  await page.goto(url);
  const header = page.locator("header");
  await header.filter({ hasText: / in 7s/ }).waitFor();
  seconds = 6;
  await header.filter({ hasText: / in 6s/ }).waitFor();
  assert.equal(await page.getByRole("status").textContent(), message);
  await page.close();
}
