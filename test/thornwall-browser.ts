import assert from "node:assert/strict";
import { once } from "node:events";
import { isDeepStrictEqual } from "node:util";
import { bots } from "../examples/thornwall/bot.ts";
import { columns, game, rows, type State } from "../examples/thornwall/game.ts";
import { createThornwallHost } from "../examples/thornwall/serve.ts";
import { checkBoardFit, tapCorner } from "./board-fit.ts";
import { launchChrome } from "./chrome.ts";

// Set SIMWREN_SHOTS to a directory to save screenshots.
const shots = process.env.SIMWREN_SHOTS;
/**
 * Ticks that the garden may run without a move. At 0 it waits for the next move, so a slow host cannot let beetles in
 * while the test acts.
 */
let clock = Number.POSITIVE_INFINITY;
let latest: State | undefined;
/** A short tick makes six waves finish quickly. */
const rules: typeof game = {
  ...game,
  tickMs: 25,
  step(state, inputs) {
    if (clock === 0 && inputs.every(input => input === null)) return state;
    clock = Math.max(0, clock - 1);
    latest = game.step(state, inputs);
    return latest;
  },
};
const browser = await launchChrome();
const { server, sockets } = createThornwallHost(rules);
const parts = { board: "canvas", columns, tile: 31, text: ["#who", "dl div", "#status"], buttons: 1 };

/** Check each phase on a phone on its side. The normal tick leaves time to measure a phase. */
async function checkPhone() {
  const { server, sockets } = createThornwallHost();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}`;
    const phone = { viewport: { width: 844, height: 390 }, hasTouch: true };
    const page = await browser.newPage(phone);
    let cells: number[] = [];
    page.on("websocket", socket =>
      socket.on("framereceived", ({ payload }) => {
        cells = JSON.parse(String(payload)).state.thorns.map((thorn: { cell: number }) => thorn.cell);
      }),
    );
    await page.goto(url);
    await page.getByText(/Open a second tab/).waitFor();
    await checkBoardFit(page, { ...parts, text: [...parts.text, "#solo"] }, "Thornwall alone");
    const partner = await browser.newPage(phone);
    await partner.goto(url);
    await page.getByText(/Open a second tab/).waitFor({ state: "hidden" });
    await checkBoardFit(page, parts, "Thornwall with two players");
    // The two corner tiles are free, so each tap must cost ten coins.
    await tapCorner(page, "canvas", "top right");
    await page.locator("#mine").filter({ hasText: /^30$/ }).waitFor();
    await tapCorner(page, "canvas", "bottom left");
    await page.locator("#mine").filter({ hasText: /^20$/ }).waitFor();
    assert.deepEqual(cells, [columns - 1, columns * (rows - 1)]);
    await tapCorner(page, "canvas", "top right");
    await page.getByText("You dug up a thorn for 6 coins.").waitFor();
    // The message can show before the server's reply, so wait for the refund.
    await page.locator("#mine").filter({ hasText: /^26$/ }).waitFor();
    assert.deepEqual(cells, [columns * (rows - 1)]);
    await page.getByRole("button", { name: "Send the wave now" }).tap();
    await page.getByText("Beetles are in the garden. You can still plant thorns.").waitFor();
    await checkBoardFit(page, parts, "Thornwall during a wave");
    await page.close();
    await partner.close();
  } finally {
    for (const socket of sockets.clients) socket.terminate();
    server.close();
  }
}
try {
  await checkPhone();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  const first = await browser.newPage({ viewport: { width: 1100, height: 860 } });
  const second = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const pages = [first, second];
  const errors: string[] = [];
  // The latest state on each page.
  const states: State[] = [];
  for (const [slot, page] of pages.entries()) {
    page.on("pageerror", error => errors.push(error.message));
    page.on("websocket", socket =>
      socket.on("framereceived", ({ payload }) => {
        states[slot] = JSON.parse(String(payload)).state;
      }),
    );
  }
  const current = () => states[0] as State;
  async function until(ready: () => boolean, reason: string) {
    const limit = Date.now() + 30_000;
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

  // Record what the page shows from its first frame, so a slow test host misses nothing.
  await first.addInitScript(() => {
    const log: string[] = [];
    Object.assign(window, { thornwallLog: log });
    const read = (selector: string) => document.querySelector(selector)?.textContent ?? "";
    new MutationObserver(() => {
      const line = `${read("#next")} ${read("#left")} | ${read("#status")}`;
      if (/\d/.test(read("#left")) && log.at(-1) !== line) log.push(line);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await first.goto(url);
  await first.getByText(/Open a second tab/).waitFor();
  // In solo practice the page counts down to the wave, counts the beetles and returns to planting.
  const planting = "Plant thorns before the beetles arrive.";
  const attack = "Beetles are in the garden. You can still plant thorns.";
  await until(() => current().wave === 2, "The first wave did not end");
  const recorded = () => first.evaluate(() => (window as unknown as { thornwallLog: string[] }).thornwallLog);
  let log: string[] = [];
  let wave = -1;
  let next = -1;
  for (const limit = Date.now() + 5000; next < 0; ) {
    log = await recorded();
    wave = log.findIndex(line => line.endsWith(attack));
    next = log.findIndex((line, index) => wave > 0 && index > wave && line.endsWith(planting));
    assert(next > 0 || Date.now() < limit, log.join("\n"));
  }
  const numbers = (lines: string[], label: string) =>
    lines.map(line => {
      const [, name, value] = /^(Next wave|Beetles left) (\d+)/.exec(line) ?? [];
      assert.equal(name, label, line);
      return Number(value);
    });
  const seconds = numbers(log.slice(0, wave), "Next wave");
  assert(
    seconds.length > 2 && seconds.every((value, index) => index === 0 || value < (seconds[index - 1] ?? 0)),
  );
  assert.equal(seconds.at(-1), 1);
  const beetles = numbers(log.slice(wave, next), "Beetles left");
  assert(
    beetles.length > 2 && beetles.every((value, index) => index === 0 || value < (beetles[index - 1] ?? 0)),
  );
  assert.match(log[next] ?? "", /^Next wave 6 s/);

  // A new player resets the garden, so an old notice about a tile goes away. From here the garden waits for moves.
  clock = 0;
  await first.locator("canvas").focus();
  await first.keyboard.press("ArrowUp");
  await first.keyboard.press("ArrowDown");
  await first.getByText(/^Column 8, row 5\./).waitFor();
  await second.goto(url);
  await second.getByText("You plant blue squares").waitFor();
  await first.getByText(planting).waitFor();
  await first.getByText(/Open a second tab/).waitFor({ state: "hidden" });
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

  // Play the bot moves through the page until the round ends. Each turn runs a few ticks and then waits for both pages.
  let captured = false;
  const limit = Date.now() + 180_000;
  for (let turn = 0; !current().outcome && Date.now() < limit; turn++) {
    const slot = turn % 2;
    const move = bots[slot]?.(current(), slot) ?? null;
    if (move && typeof move === "object" && "build" in move) {
      await press(slot, move.build);
      await until(
        () => current().thorns.some(({ cell }) => cell === move.build),
        `Player ${slot + 1} did not plant on tile ${move.build}`,
      );
    }
    clock = 4;
    await until(
      () => clock === 0 && states.every(state => isDeepStrictEqual(state, latest)),
      "A page did not get the garden",
    );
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
  await checkBoardFit(second, parts, "Thornwall after the round");
  await second.setViewportSize({ width: 844, height: 390 });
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
