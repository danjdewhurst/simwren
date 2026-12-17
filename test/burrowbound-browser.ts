import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { createBurrowboundHost } from "../examples/burrowbound/serve.ts";
import { moves } from "../examples/burrowbound/bot.ts";
import type { State } from "../examples/burrowbound/game.ts";

const browser = await chromium.launch({ executablePath: process.env.CHROME });
const { server, sockets } = createBurrowboundHost();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  const fox = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const hare = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors: string[] = [];
  const pages = [fox, hare];
  for (const page of pages) page.on("pageerror", e => errors.push(e.message));
  let state: State | undefined;
  fox.on("websocket", socket =>
    socket.on("framereceived", ({ payload }) => {
      state = JSON.parse(String(payload)).state;
    }),
  );
  await fox.goto(url);
  await fox.getByText(/second tab/).waitFor();

  await hare.goto(url);
  await hare.getByText(/both blue diamonds together/).waitFor();
  await fox.getByRole("button", { name: "Field guide" }).click();
  await fox.getByText("Back to game").click();
  await hare.getByText("Sound off").tap();
  await hare.getByText("Sound on").waitFor();
  const keys = { up: "ArrowUp", down: "ArrowDown", right: "ArrowRight", left: "ArrowLeft", act: "Space" };
  for (let i = 0; i < 160; i++) {
    const current = state as State | undefined;
    assert(current);
    if (current.outcome) break;
    await Promise.all(
      moves(current).map(async (input, index) => {
        if (!input) return;
        if (index === 0) await fox.keyboard.press(keys[input]);
        else await hare.locator('[data-action="' + input + '"]').tap();
      }),
    );
    await fox.waitForTimeout(155);
  }
  for (const page of pages) await page.getByText(/You escaped/).waitFor({ timeout: 2000 });
  await fox.keyboard.press("Space");
  await hare.getByText("Floor 1/5").waitFor({ timeout: 2000 });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
