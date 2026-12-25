import assert from "node:assert/strict";
import { once } from "node:events";
import type { Browser, Page } from "playwright-core";
import { type Burrow, player } from "../examples/burrow/game.ts";
import { createBurrowHost, createBurrowRooms } from "../examples/burrow/serve.ts";
import { game as expedition, type State as Expedition } from "../examples/burrowbound/game.ts";
import { createBurrowboundHost, createBurrowboundRooms } from "../examples/burrowbound/serve.ts";
import { chatHost } from "../examples/seed-dash/chat-host.ts";
import type { Field } from "../examples/seed-dash/game.ts";
import { createSeedDashHost, createSeedDashRooms } from "../examples/seed-dash/serve.ts";
import type { Snapshot } from "../src/game.ts";
import type { createHost, createRoomHost } from "../src/server/host.ts";
import { checkBoardFit, phones as sizes, tapCorner } from "./board-fit.ts";
import { launchChrome } from "./chrome.ts";
import { checkRoomButton } from "./example-rooms-browser.ts";
import { invite } from "./room-browser.ts";

type Host = Pick<ReturnType<typeof createHost>, "server" | "sockets">;
type Position = { x: number; y: number };

/** Join with two phones on their sides. `reach` waits until the first player stands on a tile. */
async function phones<State>(
  browser: Browser,
  { server, sockets }: Host,
  at: (state: State, slot: number) => Position | undefined,
  check: (page: Page, reach: (x: number, y: number) => Promise<void>, start: Position) => Promise<void>,
) {
  const pages: Page[] = [];
  const errors: string[] = [];
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    let latest: Snapshot<State> | undefined;
    for (let i = 0; i < 2; i++) {
      const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true });
      pages.push(page);
      page.setDefaultTimeout(30_000);
      page.on("pageerror", error => errors.push(error.message));
      if (i === 0)
        page.on("websocket", socket =>
          socket.on("framereceived", ({ payload }) => {
            const frame = JSON.parse(String(payload));
            if (frame.state) latest = frame;
          }),
        );
      await page.goto(`http://127.0.0.1:${address.port}/`);
    }
    const where = () => latest && at(latest.state, latest.slot);
    async function until(ready: () => boolean, label: string) {
      const limit = Date.now() + 30_000;
      while (!ready()) {
        assert(Date.now() < limit, `${label}. The player stands on ${JSON.stringify(where())}`);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    await until(() => !!latest?.connected.every(Boolean), "The second player did not join");
    const start = where();
    assert(start);
    await check(
      pages[0] as Page,
      (x, y) =>
        until(() => where()?.x === x && where()?.y === y, `The player did not reach column ${x}, row ${y}`),
      { ...start },
    );
    assert.deepEqual(errors, []);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}

/** The room button of a private match must cover neither the board nor a control. */
async function privateRoom(browser: Browser, host: ReturnType<typeof createRoomHost>, name: string) {
  const { server, sockets, rooms } = host;
  const pages: Page[] = [];
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    for (let i = 0; i < 2; i++) {
      const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true });
      pages.push(page);
      page.setDefaultTimeout(30_000);
      await page.goto(`http://127.0.0.1:${address.port}/`);
      await page.locator("#invite").waitFor();
    }
    const [a, b] = pages as [Page, Page];
    await invite(a, b);
    await checkRoomButton(b, name, sizes, ", canvas:visible");
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await rooms.stop();
  }
}

/** With text at 200%, a phone on its side may scroll. It must still reach and name every control. */
async function largeText(page: Page) {
  await page.setViewportSize({ width: 667, height: 375 });
  const faults = await page.evaluate(() => {
    document.documentElement.style.fontSize = "32px";
    const found: string[] = [];
    for (const button of document.querySelectorAll("button")) {
      const name = button.getAttribute("aria-label") ?? button.textContent;
      button.scrollIntoView({ block: "center" });
      const { left, right, top, bottom } = button.getBoundingClientRect();
      if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight)
        found.push(`${name} is out of reach`);
      if (document.elementFromPoint((left + right) / 2, (top + bottom) / 2) !== button)
        found.push(`${name} is covered`);
      if (button.scrollWidth > button.clientWidth) found.push(`${name} is cut off`);
    }
    if (document.documentElement.scrollWidth > innerWidth) found.push("the page scrolls sideways");
    document.documentElement.style.fontSize = "";
    scrollTo(0, 0);
    return found;
  });
  assert.deepEqual(faults, [], "Burrow Run with large text");
  await page.setViewportSize({ width: 844, height: 390 });
}

/** Show the board and every control together on a phone on its side, and play there by touch. */
export async function landscapePhones(browser: Browser) {
  await phones<Field>(
    browser,
    createSeedDashHost(),
    (state, slot) => state.birds[slot],
    async (page, reach) => {
      await page.getByText(/Two players/).waitFor();
      await page.locator("#replay button:enabled").first().waitFor();
      const parts = { board: "canvas", columns: 13, tile: 33, buttons: 2 };
      await checkBoardFit(
        page,
        { ...parts, text: ["#coral", "#sky", "#status", "#replay input", "#replay select"] },
        "Seed Dash",
      );
      await tapCorner(page, "canvas", "top right");
      await reach(12, 0);
      await tapCorner(page, "canvas", "bottom left");
      await reach(0, 8);
    },
  );
  await phones<Burrow>(browser, createBurrowHost(), player, async (page, reach, { x, y }) => {
    await page.getByText(/Two players/).waitFor();
    const parts = { board: "canvas", columns: 8, tile: 55, buttons: 5 };
    await checkBoardFit(page, { ...parts, text: ["#scene", "#scores li", "#status"] }, "Burrow Run");
    await largeText(page);
    await page.getByRole("button", { name: "Right" }).tap();
    await reach(x + 1, y);
  });
  const values = ["#fox", "#floor", "#loot", "#time", "#hare", "#goal"];
  const dungeon = { board: "canvas", columns: 17, tile: 26, text: values };
  await phones<Expedition>(
    browser,
    createBurrowboundHost(),
    (state, slot) => state.players[slot],
    async (page, reach, { x, y }) => {
      await page.getByText(/both blue diamonds together/).waitFor();
      // The sound, the field guide, four directions and Act.
      await checkBoardFit(page, { ...dungeon, buttons: 7 }, "Burrowbound");
      await page.getByRole("button", { name: "Right" }).tap();
      await reach(x + 1, y);
    },
  );
  const lost = createBurrowboundHost({
    ...expedition,
    initial: () => ({ ...expedition.initial(), outcome: "lost" }),
  });
  await phones<Expedition>(
    browser,
    lost,
    (state, slot) => state.players[slot],
    async page => {
      const restart = page.getByRole("button", { name: "New expedition" });
      await restart.waitFor();
      await checkBoardFit(page, { ...dungeon, buttons: 8 }, "Burrowbound after a loss");
      await restart.tap();
      await page.getByText(/both blue diamonds together/).waitFor();
    },
  );
  await privateRoom(browser, createSeedDashRooms(), "Seed Dash");
  await privateRoom(browser, createBurrowRooms(), "Burrow Run");
  await privateRoom(browser, createBurrowboundRooms(), "Burrowbound");
  // The chat page uses the Seed Dash page. Its chat needs the one column, also after the chat closes.
  const chat = chatHost();
  await phones<Field>(
    browser,
    chat,
    (state, slot) => state.birds[slot],
    async page => {
      await page.getByText(/Two players/).waitFor();
      const column = () => page.locator("main").evaluate(node => getComputedStyle(node).display === "block");
      assert(await page.locator("#chat").isVisible());
      assert(await column());
      for (const socket of chat.sockets.clients) socket.terminate();
      await page.locator("#chat").waitFor({ state: "detached" });
      assert(await column());
    },
  );
}

if (process.argv[1] === import.meta.filename) {
  const browser = await launchChrome();
  try {
    await landscapePhones(browser);
    console.log("Three games passed on a phone on its side.");
  } finally {
    await browser.close();
  }
}
