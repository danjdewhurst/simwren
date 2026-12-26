import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Browser, Page, WebSocketRoute } from "playwright-core";
import type { Game } from "../src/game.ts";
import { roomClientFiles } from "../src/server/client-files.ts";
import { createRoomHost } from "../src/server/host.ts";
import type { RoomOptions } from "../src/server/rooms.ts";
import { launchChrome } from "./chrome.ts";

type Host = ReturnType<typeof createRoomHost>;
type Tools = { log: { draws: number; closed: number; errors: string[] }; slow: number; broken: boolean };

const lobby = (page: Page) => page.locator("dialog[aria-labelledby=title]");
const button = (page: Page, name: string) => lobby(page).getByRole("button", { name, exact: true });
const heading = (page: Page, name: string) => lobby(page).getByRole("heading", { name, exact: true });
const says = (page: Page, text: string) => lobby(page).getByText(text).waitFor();
const roomButton = (page: Page) => page.getByRole("button", { name: "Room options" });
const field = (page: Page) => page.locator("#invite");
const code = (page: Page) => page.getByRole("textbox", { name: "Invite code" }).inputValue();
const focused = (page: Page) =>
  page.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.textContent);
const set = (page: Page, values: Partial<Tools>) =>
  page.evaluate(values => void Object.assign(window, values), values);
const log = (page: Page) => page.evaluate(() => (window as unknown as Tools).log);
const profile = (page: Page) => page.evaluate(() => localStorage.getItem("simwren.profile:/"));

const html = `<!doctype html><html lang="en"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width"><title>Lobby</title>
  <script type="importmap">{"imports":{"simwren/client":"/simwren-client.js"}}</script>
  <script type="module">
    import { connect } from "simwren/client";
    window.log = { draws: 0, closed: 0, errors: [] };
    window.reportError = error => log.errors.push(error.message);
    connect(({ state }) => {
      log.draws++;
      document.body.dataset.wins = state.wins;
      if (window.slow) return new Promise(done => setTimeout(done, window.slow));
    }, () => {
      log.closed++;
      if (window.broken) throw new Error("Missing score element");
    });
  </script><body></body></html>`;
type State = { wins: number[] };
const game: Game<State, 0> = {
  slots: 2,
  tickMs: 50,
  initial: () => ({ wins: [0, 0] }),
  accepts: (value): value is 0 => value === 0,
  step: state => ({ wins: state.wins.map(wins => wins || 1) }),
};
const host = (options: RoomOptions<State, 0, number> = {}) =>
  createRoomHost(game, { "/": ["text/html", new TextEncoder().encode(html)], ...roomClientFiles() }, options);
const openRoster = { roster: (state: State) => ({ ...state }) };

/** Open pages on a host, then close all of them and the host. No page may throw. */
async function serve(
  browser: Browser,
  { server, sockets, rooms }: Host,
  check: (open: (setup?: (page: Page) => Promise<void>) => Promise<Page>) => Promise<void>,
) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const pages: Page[] = [];
  const errors: string[] = [];
  try {
    await check(async setup => {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      pages.push(page);
      page.setDefaultTimeout(30_000);
      page.on("pageerror", error => errors.push(error.message));
      await setup?.(page);
      await page.goto(url);
      return page;
    });
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    await rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
  assert.deepEqual(errors, []);
}

/** Pass messages to the host, except that `sent` can take one and act on its connection. */
const intercept = (page: Page, sent: (message: string, socket: Link) => boolean) =>
  page.routeWebSocket("**/play", socket => {
    const upstream = socket.connectToServer();
    const link: Link = { socket, silent: false, drop: () => {} };
    link.drop = () => {
      void upstream.close({ code: 3001 });
      void socket.close({ code: 3001 });
    };
    socket.onMessage(message => {
      if (!link.silent && !sent(String(message), link)) upstream.send(message);
    });
    upstream.onMessage(message => {
      if (!link.silent) socket.send(message);
    });
  });
interface Link {
  socket: WebSocketRoute;
  /** Lose every message in both directions, as a dead network does. */
  silent: boolean;
  drop: () => void;
}

async function join(page: Page, invite: string) {
  await field(page).fill(invite);
  await button(page, "Join room").click();
}
async function pair(a: Page, b: Page) {
  await button(a, "Create room").click();
  await join(b, await code(a));
  for (const page of [a, b]) await roomButton(page).waitFor();
}
async function endMatch(page: Page) {
  await roomButton(page).click();
  await button(page, "End match").click();
  await button(page, "End for everyone").click();
}

const checks: Record<string, (browser: Browser) => Promise<void>> = {
  /** A cleanup that throws reaches the author, and the next room still draws. */
  async closedError(browser) {
    await serve(browser, host(openRoster), async open => {
      const a = await open();
      await set(a, { broken: true });
      for (const rooms of [1, 2]) {
        await button(a, "Create room").click();
        await roomButton(a).waitFor();
        const { draws } = await log(a);
        await a.waitForFunction(draws => (window as unknown as Tools).log.draws > draws, draws);
        await endMatch(a);
        await says(a, "A player ended the match.");
        await a.waitForFunction(rooms => (window as unknown as Tools).log.closed === rooms, rooms);
        assert.deepEqual((await log(a)).errors, Array(rooms).fill("Missing score element"));
      }
    });
  },

  /** The connection drops before the host reads the confirmation of a new seat. */
  async unconfirmedSeat(browser) {
    const room = host();
    await serve(browser, room, async open => {
      let drops = 0;
      let dropped = () => {};
      const flaky = (page: Page) =>
        intercept(page, (message, link) => {
          if (message !== '{"type":"ready"}' || !drops) return false;
          drops--;
          link.drop();
          dropped();
          return true;
        });
      const [a, b] = [await open(flaky), await open(flaky)];
      drops = 1;
      await button(a, "Create room").click();
      const invite = await code(a);
      drops = 2;
      await join(b, invite);
      for (const page of [a, b]) await roomButton(page).waitFor();
      assert.equal(drops, 0);
      await endMatch(a);
      for (const page of [a, b]) await says(page, "A player ended the match.");
      assert.equal(await field(b).inputValue(), "");

      // If the room is gone too, the player keeps the code to try again.
      await button(a, "Create room").click();
      const next = await code(a);
      drops = 1;
      dropped = () => {
        for (const { roomId } of room.rooms.list()) room.rooms.close(roomId);
      };
      await join(b, next);
      await says(b, "This code is invalid, full or no longer active.");
      assert.equal(await field(b).inputValue(), next);
    });
  },

  /** An invite link that arrives during an outage waits for the result. */
  async linkDuringLoss(browser) {
    const room = host();
    const accepts = room.sockets.shouldHandle;
    await serve(browser, room, async open => {
      const a = await open();
      const paste = () =>
        a.evaluate(() => {
          location.hash = "invite=ABCDEFGHJKLM";
        });
      async function lose() {
        room.sockets.shouldHandle = () => false;
        for (const socket of room.sockets.clients) socket.terminate();
        await heading(a, "Reconnecting").waitFor();
        await paste();
        await a.waitForFunction(() => !location.hash);
      }
      await button(a, "Create room").click();
      await code(a);
      // The seat comes back, so the lobby drops the link.
      await lose();
      room.sockets.shouldHandle = accepts;
      await code(a);
      await button(a, "Close room").click();
      await button(a, "End for everyone").click();
      await says(a, "A player ended the match.");
      assert.equal(await field(a).inputValue(), "");
      // The player gives up the seat, so the lobby offers the link.
      await button(a, "Create room").click();
      await code(a);
      await lose();
      await button(a, "Return to lobby").click();
      await says(a, "Your invite code is ready.");
      assert.equal(await field(a).inputValue(), "ABCD EFGH JKLM");
      room.sockets.shouldHandle = accepts;
    });
  },

  /** The request to end the match gets lost with the connection. */
  async lostEnd(browser) {
    for (const loss of ["silent", "drop"] as const) {
      const room = host();
      await serve(browser, room, async open => {
        let lost = false;
        const a = await open(page =>
          intercept(page, (message, link) => {
            if (message !== '{"type":"leave"}' || lost) return false;
            lost = true;
            if (loss === "drop") link.drop();
            else link.silent = true;
            return true;
          }),
        );
        const b = await open();
        await pair(a, b);
        await endMatch(a);
        for (const page of [a, b]) await says(page, "A player ended the match.");
        assert(lost);
        assert.deepEqual(room.rooms.list(), []);
        assert.equal(await a.evaluate(() => sessionStorage.getItem("simwren.seat:/")), null);
      });
    }
    // The host acts on the request, but its answer gets lost.
    const room = host();
    await serve(browser, room, async open => {
      let ask = false;
      const a = await open(page =>
        page.routeWebSocket("**/play", socket => {
          const upstream = socket.connectToServer();
          socket.onMessage(message => {
            if (message === '{"type":"leave"}') ask = true;
            upstream.send(message);
          });
          upstream.onClose(code => {
            void socket.close({ code: ask ? 3001 : code });
            ask = false;
          });
        }),
      );
      const b = await open();
      await pair(a, b);
      await endMatch(a);
      for (const page of [a, b]) await says(page, "A player ended the match.");
    });
  },

  /** The invite ends while the creator of an open roster has a view open. */
  async inviteExpiry(browser) {
    const room = host({ ...openRoster, inviteMs: 4000 });
    await serve(browser, room, async open => {
      const a = await open();
      const b = await open();
      async function begin() {
        await button(a, "Create room").click();
        await roomButton(a).click();
        return code(a);
      }
      const ended = () => a.waitForTimeout(5000);
      const close = async () => {
        for (const { roomId } of room.rooms.list()) room.rooms.close(roomId);
        await says(a, "A player ended the match.");
      };
      await begin();
      await button(a, "Copy code").waitFor({ state: "detached" });
      await heading(a, "Private room").waitFor();
      await close();

      await begin();
      await button(a, "End match").click();
      await button(a, "End for everyone").focus();
      await ended();
      assert.equal(await focused(a), "End for everyone");
      await heading(a, "End this match?").waitFor();
      await close();

      await join(b, await begin());
      await button(a, "Players").click();
      await button(a, "Remove Player 2").click();
      await says(a, "They lose the seat, and you get a new invite.");
      await says(a, "They lose the seat.");
      await lobby(a)
        .getByText(/^They lose the seat\.$/)
        .waitFor();
      await button(a, "Remove player").click();
      await says(b, "The host removed you from this room.");
    });
  },

  /** A frame that waits behind a slow draw must not reopen a match that the player ended. */
  async slowDraw(browser) {
    await serve(browser, host(), async open => {
      let answer = () => {};
      const a = await open(page =>
        page.routeWebSocket("**/play", socket => {
          const upstream = socket.connectToServer();
          upstream.onClose(code => {
            answer = () => void socket.close({ code });
          });
        }),
      );
      const b = await open();
      await set(a, { slow: 300 });
      await pair(a, b);
      await endMatch(a);
      await heading(a, "Match over").waitFor();
      for (let i = 0; i < 20; i++) {
        assert(await heading(a, "Match over").isVisible(), "The match came back");
        await a.waitForTimeout(50);
      }
      answer();
      await says(a, "A player ended the match.");
    });
  },

  /** A copied tab that never held the seat does not take it after an outage. */
  async copiedTab(browser) {
    await serve(browser, host(openRoster), async open => {
      const a = await open();
      await button(a, "Create room").click();
      await roomButton(a).waitFor();
      const token = await a.evaluate(() => sessionStorage.getItem("simwren.seat:/"));
      assert(token);
      let connections = 0;
      const b = await open(async page => {
        page.on("websocket", () => connections++);
        await page.addInitScript(token => sessionStorage.setItem("simwren.seat:/", token), token);
      });
      await heading(b, "Connection lost").waitFor();
      const before = connections;
      await a.context().setOffline(true);
      await heading(a, "Offline").waitFor();
      await b.evaluate(() => dispatchEvent(new Event("online")));
      await b.waitForTimeout(500);
      assert.equal(connections, before, "The copy asked for the seat by itself");
      await a.context().setOffline(false);
      await roomButton(a).waitFor();
      // The player can still choose to move to the copy.
      await button(b, "Retry now").click();
      await b.waitForTimeout(200);
      assert(connections > before);
    });
  },

  /** Automatic attempts keep the buttons and the focus. A press can end an attempt that gets no answer. */
  async reconnectView(browser) {
    await serve(browser, host(openRoster), async open => {
      let mode: "pass" | "refuse" | "hang" = "pass";
      let connections = 0;
      const a = await open(page =>
        page.routeWebSocket("**/play", socket => {
          connections++;
          if (mode === "pass") socket.connectToServer();
          // The attempt stays open for a moment, so the view during it counts too.
          if (mode === "refuse") setTimeout(() => void socket.close({ code: 3001 }), 200);
        }),
      );
      const until = async (count: number) => {
        while (connections < count) await a.waitForTimeout(20);
      };
      await button(a, "Create room").click();
      await roomButton(a).waitFor();
      mode = "refuse";
      await a.context().setOffline(true);
      await heading(a, "Offline").waitFor();
      await button(a, "Return to lobby").focus();
      await a.evaluate(() => {
        const heard: string[] = [];
        Object.assign(window, { heard });
        const root = document.activeElement?.shadowRoot;
        for (const type of ["focusout", "focusin"])
          root?.addEventListener(type, event =>
            heard.push(`${type} ${(event.target as Element).textContent}`),
          );
        const detail = root?.querySelector("#detail");
        if (detail)
          new MutationObserver(() => heard.push(detail.textContent ?? "")).observe(detail, {
            childList: true,
          });
      });
      const from = connections;
      await a.context().setOffline(false);
      await until(from + 4);
      await heading(a, "Reconnecting").waitFor();
      for (const name of ["Retry now", "Return to lobby"]) assert(await button(a, name).isVisible(), name);
      assert.equal(await focused(a), "Return to lobby");
      // A screen reader hears one change for all these attempts.
      assert.deepEqual(await a.evaluate(() => (window as unknown as { heard: string[] }).heard), [
        "Trying to restore your seat…",
      ]);

      mode = "hang";
      await until(connections + 1);
      const hung = connections;
      await button(a, "Retry now").click();
      await until(hung + 1);
      if (process.env.SIMWREN_SHOTS)
        await a.screenshot({ path: `${process.env.SIMWREN_SHOTS}/reconnecting.png` });
      mode = "pass";
      await button(a, "Return to lobby").click();
      await button(a, "Create room").click();
      await roomButton(a).waitFor();
      assert.equal((await log(a)).closed, 1);
    });
  },

  /** A player copies the progress key and restores it in another browser. */
  async progressKey(browser) {
    const saves = new Map<string, string>();
    const saving = () =>
      host({
        saves: {
          gameId: "wins",
          store: {
            read: async (_, key) => saves.get(key),
            write: async (_, key, text) => void saves.set(key, text),
          },
          progress: (state, slot) => state.wins[slot] ?? 0,
          accepts: (value): value is number => typeof value === "number",
          restore: (state, slot, wins) => ({ wins: state.wins.with(slot, wins + 6) }),
        },
      });
    await serve(browser, saving(), async open => {
      const urls: string[] = [];
      const logs: string[] = [];
      const [a, b] = [await open(), await open()];
      for (const page of [a, b]) {
        page.on("request", request => urls.push(request.url()));
        page.on("console", message => logs.push(message.text()));
      }
      await pair(a, b);
      const key = await profile(a);
      assert(key && key !== (await profile(b)));
      await a.evaluate(() => {
        const writeText = async (text: string) => {
          if (document.body.dataset.deny) throw new DOMException("Denied", "NotAllowedError");
          document.body.dataset.copied = text;
        };
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      });
      await roomButton(a).click();
      if (process.env.SIMWREN_SHOTS)
        await a.screenshot({ path: `${process.env.SIMWREN_SHOTS}/room-options.png` });
      await button(a, "Progress key").click();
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
      if (process.env.SIMWREN_SHOTS)
        await a.screenshot({ path: `${process.env.SIMWREN_SHOTS}/progress-key.png` });
      const shows = (page: Page, key: string) =>
        lobby(page).evaluate(
          (node, key) =>
            node.outerHTML.includes(key) || [...node.querySelectorAll("input")].some(i => i.value === key),
          key,
        );
      assert.equal(await shows(a, key), false, "The secret is in view");
      // Keyboard only: the first press of Tab goes to the copy button.
      await a.keyboard.press("Tab");
      await a.keyboard.press("Enter");
      await says(a, "Progress key copied.");
      assert.equal(await a.evaluate(() => document.body.dataset.copied), key);
      assert.equal(await shows(a, key), false);
      await a.evaluate(() => {
        document.body.dataset.deny = "yes";
      });
      await button(a, "Copy key").click();
      await says(a, "Select and copy the key.");
      const text = a.getByRole("textbox", { name: "Progress key", exact: true });
      assert.equal(await text.inputValue(), key);
      assert.equal(
        await text.evaluate(
          (node: HTMLInputElement) => (node.selectionEnd ?? 0) - (node.selectionStart ?? 0),
        ),
        43,
      );
      assert.equal(await text.evaluate(node => getComputedStyle(node).textTransform), "none");
      await button(a, "Back").click();
      await button(a, "Back to game").click();

      await roomButton(b).click();
      await button(b, "Progress key").click();
      const paste = b.getByRole("textbox", { name: "Progress key to restore" });
      const own = await profile(b);
      await paste.fill("ABCD EFGH JKLM");
      await paste.press("Enter");
      await says(b, "This is not a progress key.");
      assert.equal(await profile(b), own);
      await paste.fill(` ${key}\n`);
      await paste.press("Enter");
      await says(b, "Key restored. Your next room uses its progress.");
      assert.equal(await profile(b), key);
      assert.equal(await shows(b, key), false);
      await button(b, "Back").click();
      await button(b, "End match").click();
      await button(b, "End for everyone").click();
      await says(b, "A player ended the match.");
      await a.close();
      // The other browser now has the saved progress in its next room.
      const c = await open();
      await pair(b, c);
      await b.waitForFunction(() => document.body.dataset.wins?.startsWith("7"));
      assert(!urls.some(url => url.includes(key)) && !logs.some(line => line.includes(key)));
    });
    // Without saves there is no key.
    await serve(browser, host(), async open => {
      const [a, b] = [await open(), await open()];
      await pair(a, b);
      await roomButton(a).click();
      await button(a, "End match").waitFor();
      assert.equal(await button(a, "Progress key").count(), 0);
    });
  },
};

/** Check lost connections, open views and the progress key in the lobby. */
export async function lobbyRecovery(browser: Browser) {
  for (const check of Object.values(checks)) await check(browser);
}

if (process.argv[1] === import.meta.filename) {
  const browser = await launchChrome();
  try {
    const only = checks[process.argv[2] ?? ""];
    await (only ?? lobbyRecovery)(browser);
    console.log("Lobby browser check passed");
  } finally {
    await browser.close();
  }
}
