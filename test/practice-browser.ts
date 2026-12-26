import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import type { Browser, Page } from "playwright-core";
import { createTideCallHost, createTideCallRooms } from "../examples/tide-call/serve.ts";
import type { PrivateGame } from "../src/game.ts";
import type { Practice } from "../src/room.ts";
import { roomClientFiles } from "../src/server/client-files.ts";
import { createRoomHost } from "../src/server/host.ts";
import type { RoomOptions } from "../src/server/rooms.ts";
import { createLocalSaveStore } from "../src/server/saves.ts";
import { launchChrome } from "./chrome.ts";

type Host = ReturnType<typeof createRoomHost>;
type Call = { slot: number; tick: number; view: { owner: number; steps: number } };
type Tools = { practice: Practice; calls: Call[]; fail: boolean; errors: string[]; room: { close(): void } };
const lobby = (page: Page) => page.locator("dialog[aria-labelledby=title]");
const roomButton = (page: Page) => page.getByRole("button", { name: "Room options" });
const button = (page: Page, name: string) => lobby(page).getByRole("button", { name, exact: true });
const invite = (page: Page) => page.getByRole("textbox", { name: "Invite code" }).inputValue();
const tokens = (page: Page) => page.evaluate(() => sessionStorage.getItem("simwren.bots:/"));

async function until(ready: () => boolean | Promise<boolean>, reason: string) {
  const limit = Date.now() + 45_000;
  while (!(await ready())) {
    assert(Date.now() < limit, reason);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

/** Open pages on a host, then close all of them and the host. No page may throw. */
async function serve(
  browser: Browser,
  { server, sockets, rooms }: { server: Host["server"]; sockets: Host["sockets"]; rooms?: Host["rooms"] },
  check: (open: () => Promise<Page>) => Promise<void>,
) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const pages: Page[] = [];
  const errors: string[] = [];
  try {
    await check(async () => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      pages.push(page);
      page.setDefaultTimeout(45_000);
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(url);
      return page;
    });
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    await rooms?.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
  assert.deepEqual(errors, []);
}

/** Play the first card and wait for the reveal. The game ignores a press just after the focus moves to a new hand. */
async function playCard(page: Page, round: number) {
  await page.locator("#hand button:enabled").first().waitFor();
  await until(async () => {
    if (
      (await page.locator("#hand .chosen").count()) ||
      (await page.locator("#result").textContent())?.includes(`Round ${round}`)
    )
      return true;
    await page.evaluate(() => document.querySelector<HTMLElement>("#hand button:enabled")?.click());
    return false;
  }, `Card ${round} was not played`);
  await page
    .locator("#result")
    .filter({ hasText: `Round ${round}` })
    .waitFor();
}

async function tideCall(browser: Browser) {
  const host = createTideCallRooms();
  await serve(browser, host, async open => {
    const a = await open();
    await button(a, "Create room").click();
    const solo = button(a, "Play with a bot");
    await solo.waitFor();
    for (const [width, height] of [
      [320, 568],
      [844, 390],
      [390, 844],
    ] as const) {
      await a.setViewportSize({ width, height });
      const spare = await lobby(a).evaluate(node => [
        node.clientHeight - node.scrollHeight,
        node.clientWidth - node.scrollWidth,
      ]);
      assert(
        spare.every(value => value >= 0),
        `The dialog overflows at ${width}x${height}: ${spare}`,
      );
    }
    const code = await invite(a);
    await solo.focus();
    // Two quick presses give one bot.
    await a.keyboard.press("Enter");
    await a.keyboard.press("Enter");
    await roomButton(a).waitFor();
    assert.equal(host.sockets.clients.size, 2);
    await a.locator("#rival-name").filter({ hasText: /^Bot$/ }).waitFor();
    const { roomId } = host.rooms.list()[0] ?? {};
    await playCard(a, 1);

    // Each reload brings both seats back in the same match.
    for (const round of [2, 3]) {
      const before = await tokens(a);
      assert(before);
      await a.reload();
      await roomButton(a).waitFor();
      await until(async () => (await tokens(a)) !== before, "The bot kept a used token");
      await a
        .locator("#round")
        .filter({ hasText: String(round) })
        .waitFor();
      await playCard(a, round);
    }
    // Both lose the network and return.
    await a.context().setOffline(true);
    await lobby(a).getByText("Offline").waitFor();
    await a.context().setOffline(false);
    await roomButton(a).waitFor();
    await playCard(a, 4);
    await playCard(a, 5);
    await a.locator("#again").waitFor();
    // The bot agrees to a rematch, but never asks for one.
    await a.waitForTimeout(600);
    await a.locator("#again").click();
    await a.locator("#round").filter({ hasText: "1" }).waitFor();
    await a.locator("#hand button:enabled").first().waitFor();
    assert.equal(host.rooms.list()[0]?.roomId, roomId);
    assert.equal(host.rooms.list().length, 1);

    const b = await open();
    await b.locator("#invite").fill(code);
    await button(b, "Join room").click();
    await lobby(b)
      .getByText(/no longer active/)
      .waitFor();

    // The end of the match also ends the bot.
    await roomButton(a).click();
    await button(a, "End match").click();
    await button(a, "End for everyone").click();
    await button(a, "Create room").waitFor();
    await until(() => host.sockets.clients.size === 0, "The bot stayed connected");
    assert.equal(await tokens(a), null);

    // A friend who joins first gets the seat, and a guest never sees the button.
    await button(a, "Create room").click();
    await b.locator("#invite").fill(await invite(a));
    await button(b, "Join room").click();
    for (const page of [a, b]) await roomButton(page).waitFor();
    assert.equal(await tokens(a), "[]");
    assert.equal(host.sockets.clients.size, 2);
  });

  const local = createTideCallHost();
  await serve(browser, local, async open => {
    const a = await open();
    const solo = a.getByRole("button", { name: "Play with a bot" });
    await solo.focus();
    await a.keyboard.press("Enter");
    await a.keyboard.press("Enter");
    await a.locator("#hand button:enabled").first().waitFor();
    assert.equal(await solo.isVisible(), false);
    // The keyboard goes on to the cards.
    assert(
      await a
        .locator("#hand button")
        .first()
        .evaluate(node => node === document.activeElement),
    );
    const b = await open();
    await b.getByText("Room full", { exact: false }).first().waitFor();
    for (let round = 1; round <= 5; round++) await playCard(a, round);
    await a.locator("#again").waitFor();
    await a.close();
    await until(() => local.sockets.clients.size === 0, "The bot outlived its page");
    // A second person takes the seat as before, and the button goes away.
    await b.reload();
    await b.getByRole("button", { name: "Play with a bot" }).waitFor();
    const c = await open();
    for (const page of [b, c]) await page.locator("#hand button:enabled").first().waitFor();
    assert.equal(await b.getByRole("button", { name: "Play with a bot" }).isVisible(), false);
  });
}

const page = `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width"><title>Bots</title>
  <script type="importmap">{"imports":{"simwren/client":"/simwren-client.js"}}</script>
  <script type="module">
    import { connect } from "simwren/client";
    Object.assign(window, { calls: [], errors: [], fail: false });
    window.reportError = error => errors.push(error.message);
    const room = connect(({ state }) => { document.body.dataset.sum = state.sum; }, () => {});
    window.room = room;
    window.practice = room.practice([0, 1, 2, 3].map(slot => (view, tick) => {
      if (window.fail) throw new Error("A broken bot");
      calls.push({ slot, tick, view });
      return 1;
    }));
  </script><body></body></html>`;
type State = { sum: number; steps: number };
const game: PrivateGame<State, 1, { entities: []; sum: number; steps: number; owner: number }> = {
  slots: 4,
  tickMs: 50,
  initial: () => ({ sum: 0, steps: 0 }),
  accepts: (value): value is 1 => value === 1,
  step: ({ sum, steps }, inputs) => ({ sum: sum + inputs.filter(Boolean).length, steps: steps + 1 }),
  view: (state, owner) => ({ entities: [], ...state, owner }),
};
const host = (options: RoomOptions<State, 1, number>, rules = game) =>
  createRoomHost(
    rules,
    { "/": ["text/html", new TextEncoder().encode(page)], ...roomClientFiles() },
    options,
  );
const tool = <T>(page: Page, read: (tools: Tools) => T) => page.evaluate(`(${read})(window)`) as Promise<T>;

async function openRoster(browser: Browser) {
  const open = host({ roster: state => ({ ...state }), partial: true });
  await serve(browser, open, async openPage => {
    const a = await openPage();
    const connected = () => open.rooms.list()[0]?.connected.filter(Boolean).length ?? 0;
    // No bot starts before a room exists.
    assert.equal(await tool(a, ({ practice }) => practice.start()), false);
    await button(a, "Create room").click();
    await roomButton(a).click();
    const code = await invite(a);
    await button(a, "Players").click();
    await button(a, "Add a bot").click();
    await until(() => connected() === 2, "The first bot did not join");
    await button(a, "Remove \u2068Bot\u2069").waitFor();
    // More presses than free seats.
    for (let i = 0; i < 4; i++) await button(a, "Add a bot").click({ force: true, noWaitAfter: true });
    await until(() => connected() === 4, "The room did not fill");
    await button(a, "Remove \u2068Bot 3\u2069").waitFor();
    assert.equal(await button(a, "Add a bot").isDisabled(), true);
    assert.equal(await tool(a, ({ practice }) => practice.active), 3);

    // Each bot gets only its own view, at most once for each tick.
    await until(() => tool(a, ({ calls }) => calls.length > 30), "The bots do not play");
    const calls = await tool(a, ({ calls }) => calls);
    assert.deepEqual([...new Set(calls.map(({ slot }) => slot))].sort(), [1, 2, 3]);
    assert(calls.every(({ slot, view }) => view.owner === slot));
    // Each call names the next step, as in a playtest.
    assert(calls.every(({ tick, view }) => tick === view.steps + 1));
    assert.equal(new Set(calls.map(({ slot, tick }) => `${slot}:${tick}`)).size, calls.length);
    await a.waitForFunction(() => Number(document.body.dataset.sum) > 10);

    // The player's own bot leaves without a question, and the invite stays. A friend takes the seat.
    await button(a, "Remove \u2068Bot 2\u2069").click();
    await until(() => connected() === 3, "The bot kept its seat");
    await button(a, "Add a bot").and(a.locator(":enabled")).waitFor();
    await button(a, "Back").click();
    assert.equal(await invite(a), code);
    const b = await openPage();
    await b.locator("#invite").fill(code);
    await button(b, "Join room").click();
    await roomButton(b).click();
    assert.equal(await tool(b, ({ practice }) => practice.start()), false);
    assert.equal(await button(b, "Players").count(), 0);

    // All the bots return after a reload.
    await a.reload();
    await roomButton(a).waitFor();
    await until(() => connected() === 4, "The bots did not return");
    assert.equal(await tool(a, ({ practice }) => practice.active), 2);

    // A bot that throws stops alone. The game and the other player go on.
    await tool(a, tools => {
      tools.fail = true;
    });
    await until(() => connected() === 2, "The broken bots kept their seats");
    assert.deepEqual(await tool(a, ({ errors }) => errors), ["A broken bot", "A broken bot"]);
    assert.equal(await tool(a, ({ practice }) => practice.active), 0);
    assert.equal(await tokens(a), "[]");
    await tool(a, tools => {
      tools.fail = false;
    });

    // The bots leave together with their player.
    assert.equal(await tool(a, ({ practice }) => practice.start()), true);
    await until(() => connected() === 3, "The bot did not join");
    await roomButton(a).click();
    await button(a, "Leave room").click();
    await lobby(a).getByText("The others keep playing.").waitFor();
    await button(a, "Leave room").click();
    await lobby(a).getByText("You left the room.").waitFor();
    await until(() => connected() === 1, "The bot stayed");
    await until(() => open.sockets.clients.size === 1, "The bot stayed connected");
  });
}

async function fixedSeats(browser: Browser) {
  // The player can fill a room for four with one friend and two bots, and take the bots back before the start.
  const fixed = host({});
  await serve(browser, fixed, async openPage => {
    const a = await openPage();
    await button(a, "Create room").click();
    await button(a, "Play with a bot").click();
    await lobby(a).getByText("2 of 4 players are here.").waitFor();
    await tool(a, ({ practice }) => practice.stop());
    await lobby(a).getByText("1 of 4 players is here.").waitFor();
    assert.deepEqual(await tool(a, ({ calls }) => calls), [], "A bot must wait for the start");
    for (const here of [2, 3]) {
      await button(a, "Play with a bot").click();
      await lobby(a).getByText(`${here} of 4 players are here.`).waitFor();
    }
    const b = await openPage();
    await b.locator("#invite").fill(await invite(a));
    await button(b, "Join room").click();
    for (const page of [a, b]) await roomButton(page).waitFor();
    // The seat is gone after the reload, so the page forgets the bots too.
    const [room] = fixed.rooms.list();
    assert(room);
    await a.evaluate(() => sessionStorage.setItem("simwren.seat:/", "a".repeat(43)));
    await a.reload();
    await lobby(a)
      .getByText(/reserved seat has expired/)
      .waitFor();
    assert.equal(await tokens(a), null);
    assert.equal(await tool(a, ({ practice }) => practice.active), 0);
  });

  const directory = mkdtempSync(path(tmpdir(), "simwren-practice-"));
  try {
    const saving = host({
      saves: {
        gameId: "bots",
        store: createLocalSaveStore(path(directory, "saves")),
        progress: ({ sum }) => sum,
        accepts: (value): value is number => typeof value === "number",
        restore: state => state,
      },
    });
    await serve(browser, saving, async openPage => {
      const a = await openPage();
      await button(a, "Create room").click();
      await button(a, "Copy code").waitFor();
      assert.equal(await button(a, "Play with a bot").count(), 0);
      assert.equal(await tool(a, ({ practice }) => practice.start()), false);
      assert.equal(saving.sockets.clients.size, 1);
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const open = { roster: (state: State) => ({ ...state }) };
/** Create an open roster and open the view that can add a bot. */
async function create(page: Page, name = "") {
  await page.locator("#name").fill(name);
  await button(page, "Create room").click();
  await roomButton(page).click();
  const code = await invite(page);
  await button(page, "Players").click();
  return code;
}
async function join(page: Page, code: string, name = "") {
  await page.locator("#name").fill(name);
  await page.locator("#invite").fill(code);
  await button(page, "Join room").click();
  await roomButton(page).waitFor();
}
const here = (room: Host) => room.rooms.list()[0]?.connected.filter(Boolean).length ?? 0;

const recovery: Record<string, (browser: Browser) => Promise<void>> = {
  async close(browser) {
    const room = host(open);
    let connections = 0;
    room.sockets.on("connection", () => connections++);
    await serve(browser, room, async openPage => {
      const a = await openPage();
      await create(a);
      await button(a, "Add a bot").click();
      await until(() => here(room) === 2, "The bot did not join");
      await tool(a, tools => tools.room.close());
      await until(() => room.sockets.clients.size === 0, "The page stayed connected");
      // The first retry of a bot comes after 300 ms.
      await a.waitForTimeout(1500);
      assert.equal(connections, 2, "A bot came back without its player");
    });
  },

  async copiedTab(browser) {
    const room = host(open);
    await serve(browser, room, async openPage => {
      const a = await openPage();
      await create(a);
      await button(a, "Add a bot").click();
      await until(() => here(room) === 2, "The bot did not join");
      const copy = await a.evaluate(() => Object.entries(sessionStorage));
      const bot: string = JSON.parse((await tokens(a)) ?? "[]")[0];
      assert(bot);
      const b = await openPage();
      const sent: string[] = [];
      b.on("websocket", socket => socket.on("framesent", ({ payload }) => sent.push(String(payload))));
      await b.evaluate(entries => {
        for (const [key, value] of entries) sessionStorage.setItem(key, value);
      }, copy);
      await b.reload();
      await lobby(b).getByText("Connection lost").waitFor();
      assert(sent.length > 1);
      assert(!sent.some(frame => frame.includes(bot)), "The copied tab asked for the seat of the bot");
      assert.equal(here(room), 2);
      await button(b, "Return to lobby").click();
      assert.equal(await tool(b, ({ practice }) => practice.active), 0);
      assert.equal(here(room), 2);
    });
  },

  async partialReturn(browser) {
    const room = host(open);
    await serve(browser, room, async openPage => {
      const a = await openPage();
      await create(a);
      for (const count of [2, 3]) {
        await button(a, "Add a bot").click();
        await until(() => here(room) === count, "The bot did not join");
      }
      const before: string[] = JSON.parse((await tokens(a)) ?? "[]");
      assert.equal(before.length, 2);
      // The host never gets the last of the three connections of the next page.
      let connections = 0;
      let hold = true;
      await a.routeWebSocket("**/play", socket => {
        if (!hold || ++connections < 3) socket.connectToServer();
      });
      await a.reload();
      const saved = async (): Promise<string[]> => JSON.parse((await tokens(a)) ?? "[]");
      await until(async () => !(await saved()).includes(before[0] ?? ""), "The first bot did not return");
      assert.deepEqual([(await saved()).length, (await saved())[1]], [2, before[1]]);
      hold = false;
      await a.reload();
      await until(() => here(room) === 3, "A second reload lost a bot");
    });
  },

  async unknownSaves(browser) {
    const directory = mkdtempSync(path(tmpdir(), "simwren-practice-"));
    const saving = host({
      saves: {
        gameId: "bots",
        store: createLocalSaveStore(path(directory, "saves")),
        progress: ({ sum }) => sum,
        accepts: (value): value is number => typeof value === "number",
        restore: state => state,
      },
    });
    try {
      for (const [room, key] of [
        [saving, "simwren.profile:/"],
        [host({}), "simwren.bots:/"],
      ] as const)
        await serve(browser, room, async openPage => {
          const a = await openPage();
          await button(a, "Create room").click();
          await button(a, "Copy code").waitFor();
          await a.evaluate(key => {
            localStorage.removeItem(key);
            sessionStorage.removeItem(key);
          }, key);
          await a.reload();
          await button(a, "Copy code").waitFor();
          assert.equal(await button(a, "Play with a bot").count(), 0, key);
          assert.equal(await tool(a, ({ practice }) => practice.start()), false);
        });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },

  async sameTick(browser) {
    const room = host(open, { ...game, tickMs: 60_000 });
    await serve(browser, room, async openPage => {
      const a = await openPage();
      await create(a);
      await button(a, "Add a bot").click();
      await until(() => tool(a, ({ calls }) => calls.length > 0), "The bot did not play");
      const before = await tokens(a);
      [...room.sockets.clients][1]?.terminate();
      await until(async () => (await tokens(a)) !== before && here(room) === 2, "The bot did not return");
      // The next draw needs some milliseconds after the new token.
      await a.waitForTimeout(500);
      const calls = await tool(a, ({ calls }) => calls.map(({ slot, tick }) => `${slot}:${tick}`));
      assert.deepEqual(calls, ["1:1"], "The bot answered twice in one tick");
    });
  },

  async refused(browser) {
    const room = host({}, { ...game, slots: 2 });
    const accepts = room.sockets.shouldHandle;
    await serve(browser, room, async openPage => {
      const a = await openPage();
      await button(a, "Create room").click();
      const solo = button(a, "Play with a bot");
      await solo.waitFor();
      room.sockets.shouldHandle = () => false;
      await solo.click();
      await lobby(a).getByText("The bot could not join.").waitFor();
      // The player can try again from the same view.
      if (process.env.SIMWREN_SHOTS)
        await a.screenshot({ path: `${process.env.SIMWREN_SHOTS}/bot-refused.png` });
      assert.equal(await solo.isEnabled(), true, "A refused bot must leave the button on");
      room.sockets.shouldHandle = accepts;
      await solo.click();
      await roomButton(a).waitFor();
    });
  },

  async reserved(browser) {
    for (const name of ["Bo", ""]) {
      const room = host(open, { ...game, slots: 2 });
      await serve(browser, room, async openPage => {
        const a = await openPage();
        const code = await create(a);
        const b = await openPage();
        await join(b, code, name);
        await until(() => here(room) === 2, "The friend did not join");
        await b.close();
        await until(() => here(room) === 1, "The friend stayed");
        if (name) {
          await lobby(a).getByText("(away)").waitFor();
          assert.equal(await button(a, "Add a bot").isDisabled(), true, "The seat belongs to Bo");
          assert.equal(await tool(a, ({ practice }) => practice.start()), false);
        } else {
          // The page cannot see this reservation, so the host refuses the bot.
          await button(a, "Add a bot").and(a.locator(":enabled")).click();
          await lobby(a).getByText("The bot could not join.").waitFor({ timeout: 10_000 });
          assert.equal(await tool(a, ({ practice }) => practice.active), 0);
        }
      });
    }
  },
};

/** Play against bots in private rooms and on the local page of Tide Call. */
export async function practiceRooms(browser: Browser) {
  await tideCall(browser);
  await openRoster(browser);
  await fixedSeats(browser);
  for (const check of Object.values(recovery)) await check(browser);
}

if (process.argv[1] === import.meta.filename) {
  const browser = await launchChrome();
  try {
    const only = recovery[process.argv[2] ?? ""];
    await (only ?? practiceRooms)(browser);
    console.log("Practice browser check passed");
  } finally {
    await browser.close();
  }
}
