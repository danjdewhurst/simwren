import assert from "node:assert/strict";
import { once } from "node:events";
import { bots } from "../examples/thornwall/bot.ts";
import { columns, game, rows, type State } from "../examples/thornwall/game.ts";
import { createThornwallHost } from "../examples/thornwall/serve.ts";
import { launchChrome } from "./chrome.ts";

// Set SIMWREN_SHOTS to a directory to save screenshots. A short tick makes six waves finish quickly.
const shots = process.env.SIMWREN_SHOTS;
const browser = await launchChrome();
const { server, sockets } = createThornwallHost({ ...game, tickMs: 25 });
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  const first = await browser.newPage({ viewport: { width: 1100, height: 860 } });
  const second = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const pages = [first, second];
  const errors: string[] = [];
  let state: State | undefined;
  for (const page of pages) page.on("pageerror", error => errors.push(error.message));
  first.on("websocket", socket =>
    socket.on("framereceived", ({ payload }) => {
      state = JSON.parse(String(payload)).state;
    }),
  );
  const current = () => state as State;
  async function until(ready: () => boolean, reason: string) {
    const limit = Date.now() + 5000;
    while (!ready()) {
      assert(Date.now() < limit, reason);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
  async function press(slot: number, cell: number) {
    const canvas = (pages[slot] as typeof first).locator("canvas");
    const box = await canvas.boundingBox();
    assert(box);
    const position = {
      x: (((cell % columns) + 0.5) * box.width) / columns,
      y: ((Math.floor(cell / columns) + 0.5) * box.height) / rows,
    };
    await (slot === 0 ? canvas.click({ position }) : canvas.tap({ position }));
  }

  await first.goto(url);
  await first.getByText(/Open a second tab/).waitFor();
  await second.goto(url);
  await second.getByText("You plant blue squares").waitFor();
  assert.equal(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  // Plant with the keyboard. The marker starts in the middle and moves one tile up.
  await first.locator("canvas").focus();
  await first.keyboard.press("ArrowUp");
  await first.getByText("Column 8, row 4. You can plant here.").waitFor();
  await first.keyboard.press("Enter");
  await until(() => current().thorns.length === 1, "The keyboard did not plant a thorn");
  // The marker follows the mouse. It stays when the mouse leaves a focused garden, and clears otherwise.
  const garden = first.locator("canvas");
  const area = await garden.boundingBox();
  assert(area);
  const hover = () => first.mouse.move(area.x + (2.5 * area.width) / columns, area.y + area.height / 2);
  await hover();
  await first.mouse.move(0, 0);
  await first.keyboard.press("ArrowUp");
  await first.getByText(/^Column 3, row 4\./).waitFor();
  await garden.blur();
  await hover();
  await first.mouse.move(0, 0);
  await garden.focus();
  await first.keyboard.press("ArrowDown");
  await first.getByText(/^Column 8, row 6\./).waitFor();
  await first.keyboard.press("ArrowUp");
  await first.keyboard.press("ArrowUp");
  const cell = 3 * columns + 7;
  await first.keyboard.press("ArrowUp");
  await first.keyboard.press("ArrowDown");
  await first.getByText("Your thorn. Press Enter to dig it up.").waitFor();
  await press(1, cell);
  await second.getByText("A thorn already grows here.").waitFor();
  await press(0, cell);
  await until(() => current().thorns.length === 0, "The owner did not dig up the thorn");
  assert.deepEqual(current().coins, [36, 40]);

  // Play the bot moves through the page until the round ends.
  let captured = false;
  const limit = Date.now() + 50_000;
  for (let turn = 0; !current().outcome && Date.now() < limit; turn++) {
    const slot = turn % 2;
    const before = current();
    const move = bots[slot]?.(before, slot) ?? null;
    if (move && typeof move === "object" && "build" in move) await press(slot, move.build);
    else await new Promise(resolve => setTimeout(resolve, 15));
    if (shots && !captured && current().wave === 4 && current().beetles.length > 5) {
      captured = true;
      await first.locator("canvas").focus();
      await first.mouse.move(0, 0);
      await first.screenshot({ path: `${shots}/thornwall.png` });
      await second.screenshot({ path: `${shots}/thornwall-phone.png` });
    }
  }
  assert.equal(current().outcome, "won");
  for (const page of pages) await page.getByText(/You win!/).waitFor();
  await second.getByRole("button", { name: "Play again" }).tap();
  await first.getByText("Plant thorns before the beetles arrive.").waitFor();
  assert.equal(current().thorns.length, 0);
  await second.close();
  await first.getByText(/Open a second tab/).waitFor();
  // The keyboard marker does not replace the disconnect message.
  for (const socket of sockets.clients) socket.terminate();
  await first.getByText("Disconnected. Reload to rejoin.").waitFor();
  await garden.focus();
  await first.keyboard.press("ArrowUp");
  assert.equal(await first.locator("#status").textContent(), "Disconnected. Reload to rejoin.");
  assert.deepEqual(errors, []);
  console.log("Thornwall browser check passed");
} finally {
  await browser.close();
  for (const socket of sockets.clients) socket.terminate();
  server.close();
}
