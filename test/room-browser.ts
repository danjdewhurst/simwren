import assert from "node:assert/strict";
import { once } from "node:events";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import type { Browser, Page, WebSocketRoute } from "playwright-core";
import type { Game, PrivateGame } from "../src/game.ts";
import { roomClientFiles } from "../src/server/client-files.ts";
import { createRoomHost } from "../src/server/host.ts";
import { peer } from "./room-peer.ts";

type Host = ReturnType<typeof createRoomHost>;
const lobby = (page: Page) => page.locator("dialog[aria-labelledby=title]");
const roomButton = (page: Page) => page.getByRole("button", { name: "Room options" });

export async function invite(a: Page, b: Page) {
  // Chrome closes a dialog on a repeated Escape without a cancelable event.
  const pressEscape = async () => {
    for (let i = 0; i < 4; i++) {
      await a.keyboard.press("Escape");
      await a.waitForTimeout(50);
    }
    // The page can reopen the dialog a moment later on a busy computer.
    await a.locator("dialog[aria-labelledby=title][open]").waitFor();
  };
  await pressEscape();
  await a.getByRole("button", { name: "Create room" }).click();
  await lobby(a)
    .getByRole("timer")
    .filter({ hasText: /Room expires in [45]:\d\d/ })
    .waitFor();
  await pressEscape();
  // Android Back closes the dialog without a key event. The room button must bring it back.
  // An earlier Escape that the page refused must not count, so give the page activation first.
  for (const refused of [false, true]) {
    if (refused) {
      await lobby(a).locator("#detail").click();
      await a.keyboard.press("Escape");
    }
    await a.waitForTimeout(100);
    await lobby(a).evaluate(node => {
      (node as HTMLDialogElement).close();
      return new Promise(resolve => setTimeout(resolve, 50));
    });
    await roomButton(a).click();
  }
  const code = await a.getByRole("textbox", { name: "Invite code" }).inputValue();
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}( [A-HJ-NP-Z2-9]{4}){2}$/);
  const field = b.locator("#invite");
  const join = b.getByRole("button", { name: "Join room" });
  await field.fill("bad");
  await join.tap();
  await lobby(b)
    .getByText(/12 characters/)
    .waitFor();
  await field.fill(code.toLowerCase().replaceAll(" ", "-"));
  await join.tap();
  for (const page of [a, b]) {
    await roomButton(page).waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(new URL(page.url()).search, "");
    assert.equal(new URL(page.url()).hash, "");
    assert(
      await page.evaluate(() => {
        const stored = sessionStorage.getItem("simwren.seat:/");
        return !!stored && /^[\w-]{43}$/.test(stored) && !document.body.textContent?.includes(stored);
      }),
    );
  }
  assert.equal(await a.locator("input[readonly]:visible").count(), 0);
}

/** Start another match in the same room by keyboard and touch. Leave both players at its final score. */
async function rematch(a: Page, b: Page, host: Host) {
  const id = host.rooms.list()[0]?.roomId;
  const again = (page: Page) => page.getByRole("button", { name: "Play again" });
  const cards = (page: Page) => page.locator("#hand button");
  const prompt = (page: Page, text: string) => page.locator("#prompt").filter({ hasText: text }).waitFor();
  const phone = b.viewportSize();
  assert(phone);
  for (const [width, height] of [
    [360, 640],
    [844, 390],
  ] as const) {
    await b.setViewportSize({ width, height });
    const [first, second] = await Promise.all([again(b).boundingBox(), b.locator("#retry").boundingBox()]);
    assert(first && second);
    for (const box of [first, second]) {
      assert(box.height >= 44 && box.width >= 44 && box.x >= 0 && box.x + box.width <= width);
      assert(box.y >= 0 && box.y + box.height <= height);
    }
    assert(first.x + first.width <= second.x, "Separate the rematch from End match");
    assert(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await b.setViewportSize(phone);

  // The button ignores a press just after the final reveal.
  await a.waitForTimeout(500);
  // The last card had the keyboard focus. Two presses still count as one request.
  assert(await again(a).evaluate(node => node === document.activeElement));
  await a.keyboard.press("Enter");
  await a.keyboard.press("Enter");
  await prompt(a, "Waiting for your rival");
  await prompt(b, "Your rival wants a rematch");
  assert.equal(await again(a).getAttribute("aria-disabled"), "true");
  assert(await again(a).evaluate(node => node === document.activeElement));
  assert.equal(await cards(a).count(), 0);

  // The request survives a reload and an outage. Neither one starts the match.
  await a.reload();
  await prompt(a, "Waiting for your rival");
  assert.equal(await again(a).getAttribute("aria-disabled"), "true");
  await b.context().setOffline(true);
  try {
    await lobby(b).getByText("Offline").waitFor();
    await lobby(a).getByText("Match paused").waitFor();
  } finally {
    await b.context().setOffline(false);
  }
  for (const page of [a, b]) await roomButton(page).waitFor();
  await prompt(b, "Your rival wants a rematch");
  assert.equal(await cards(b).count(), 0);

  await again(a).focus();
  // The new cards appear under the button, so a quick second tap must not lock one.
  const spot = await again(b).boundingBox();
  assert(spot);
  const [x, y] = [spot.x + spot.width / 2, spot.y + spot.height / 2];
  await b.touchscreen.tap(x, y);
  await cards(b).first().waitFor();
  await b.touchscreen.tap(x, y);
  await cards(a).first().waitFor();
  assert.equal(host.rooms.list()[0]?.roomId, id);
  assert(
    await cards(a)
      .first()
      .evaluate(node => node === document.activeElement),
  );
  for (const page of [a, b]) {
    await prompt(page, "Choose a card");
    assert.equal(await cards(page).count(), 5);
    assert.equal(await page.locator("#you").textContent(), "0");
    assert.equal(await page.locator("#round").textContent(), "1");
    assert.equal(await page.locator("#next > *:visible").count(), 0);
  }
  await b.waitForTimeout(600);
  assert.equal(await b.locator("#hand .chosen").count(), 0);
  // A second quick press on the last card lands on the rematch button. It must not ask for a match.
  await a.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>("#again");
    if (!button) throw new Error("Missing #again.");
    new MutationObserver((_, observer) => {
      if (button.hidden) return;
      observer.disconnect();
      button.click();
      document.body.dataset.early = "pressed";
    }).observe(button, { attributes: true });
  });
  for (let round = 1; round <= 5; round++) {
    await cards(a).first().press("Enter");
    await cards(b).last().tap();
    for (const page of [a, b])
      await page
        .locator("#result")
        .filter({ hasText: "Round " + round })
        .waitFor();
  }
  await again(b).waitFor();
  await a.waitForFunction(() => document.body.dataset.early === "pressed");
  await a.waitForTimeout(600);
  assert.equal(await again(a).getAttribute("aria-disabled"), "false");
  await prompt(b, "Final score");
}

export async function recoverTideCall(a: Page, b: Page, host: Host) {
  const id = host.rooms.list()[0]?.roomId;
  assert(id);
  const cards = (page: Page) => page.locator("#hand button");
  const hand = await cards(a).allTextContents();
  const rival = await cards(b).allTextContents();
  assert.equal(hand.length, 5);
  assert.equal(rival.length, 5);
  assert(!hand.some(card => rival.includes(card)));
  await cards(a).first().press("Enter");
  await a.locator("#prompt").filter({ hasText: "locked" }).waitFor();
  const before = await b.locator("main").innerText();
  const old = await a.evaluate(() => sessionStorage.getItem("simwren.seat:/"));
  // Loading a new document must reconstruct the controls from just the private view.
  await a.reload();
  await a.locator("#prompt").filter({ hasText: "locked" }).waitFor();
  assert(await a.evaluate(token => token !== sessionStorage.getItem("simwren.seat:/"), old));
  assert.deepEqual(await cards(a).allTextContents(), hand);
  assert.equal(await a.locator("#hand .chosen").textContent(), hand[0]);
  assert.equal(await a.locator('#hand [aria-disabled="true"]').count(), hand.length);
  await roomButton(b).waitFor();
  assert.equal(await b.locator("main").innerText(), before);

  // Chromium can retain an open loopback socket despite the offline event.
  // A player must see the pause and must never send a stale command.
  await a.context().setOffline(true);
  try {
    await lobby(a).getByText("Offline").waitFor();
    await lobby(b).getByText("Match paused").waitFor();
    assert.equal(host.rooms.list()[0]?.phase, "paused");
  } finally {
    await a.context().setOffline(false);
  }
  await roomButton(a).waitFor();
  await roomButton(b).waitFor();
  assert.equal(await a.locator("#hand .chosen").textContent(), hand[0]);
  assert.equal(await b.locator("main").innerText(), before);

  // An abrupt network loss also recovers automatically, with no page reload.
  const [guest] = host.sockets.clients;
  assert(guest);
  const disconnected = lobby(a).getByText("Match paused").waitFor();
  guest.terminate();
  await disconnected;
  await roomButton(a).waitFor();
  await roomButton(b).waitFor();
  assert.equal(host.rooms.list()[0]?.roomId, id);
  assert.equal(await a.locator("#hand .chosen").textContent(), hand[0]);
  assert.deepEqual(await cards(b).allTextContents(), rival);
  await cards(b).last().tap();
  for (const page of [a, b]) await page.locator("#result").filter({ hasText: "Round 1" }).waitFor();
  assert.equal(await b.locator("#theirs .card").textContent(), hand[0]);
  for (let round = 2; round <= 5; round++) {
    await cards(a).first().press("Enter");
    await cards(b).last().tap();
    for (const page of [a, b])
      await page
        .locator("#result")
        .filter({ hasText: "Round " + round })
        .waitFor();
  }
  await rematch(a, b, host);
  await b.locator("#retry").filter({ hasText: "End match" }).tap();
  await b.getByRole("button", { name: "Keep playing" }).tap();
  await roomButton(a).click();
  await a.getByRole("button", { name: "End match" }).click();
  await a.getByRole("button", { name: "End for everyone" }).click();
  for (const page of [a, b]) {
    await lobby(page).getByText("A player ended the match.").waitFor();
    assert(await page.evaluate(() => !sessionStorage.getItem("simwren.seat:/")));
  }
  assert.deepEqual(host.rooms.list(), []);
  host.rooms.setDraining(true);
  await a.getByRole("button", { name: "Create room" }).click();
  await lobby(a)
    .getByText(/New rooms are on hold/)
    .waitFor();
  assert.deepEqual(host.rooms.list(), []);
  host.rooms.setDraining(false);
  await invite(a, b);
  assert.notEqual(host.rooms.list()[0]?.roomId, id);
  assert.equal(await cards(a).count(), 5);
  assert.equal(await a.locator("#round").textContent(), "1");
}

/** Check when a returning page retries after each mix of failures. */
export async function retrySchedule(browser: Browser, url: string) {
  // d: disconnected, b: busy, o: occupied, s: a seat offer and then a disconnect. The last one repeats.
  async function attempts(script: string) {
    const page = await browser.newPage();
    try {
      await page.clock.install();
      await page.addInitScript(script => {
        const times: number[] = [];
        const token = "a".repeat(43);
        sessionStorage.setItem("simwren.seat:/", token);
        class ScriptedSocket {
          static OPEN = 1;
          readyState = 1;
          onmessage?: (event: { data: string }) => void;
          onclose?: (event: { code: number }) => void;
          constructor() {
            const step = script[times.length] ?? script.at(-1);
            times.push(performance.now());
            setTimeout(() => {
              const seat = { type: "seat", roomId: "test", slot: 0, token, reconnectMs: 60000 };
              if (step === "s") this.onmessage?.({ data: JSON.stringify(seat) });
              this.onclose?.({ code: step === "o" ? 4009 : step === "b" ? 4010 : 1006 });
            });
          }
          send() {}
          close() {}
        }
        Object.assign(window, { WebSocket: ScriptedSocket, times });
      }, script);
      await page.goto(url);
      await page.waitForFunction(() => (window as unknown as { times: number[] }).times.length > 0);
      await page.clock.runFor(400_000);
      const times = await page.evaluate(() => (window as unknown as { times: number[] }).times);
      // The page stops by itself and offers the button.
      await lobby(page).getByText("Connection lost").waitFor();
      return times;
    } finally {
      await page.close();
    }
  }
  const failed = "d".repeat(16);
  const last = (times: number[], first: number) => Math.round((times.at(-1) ?? 0) - (times[first] ?? 0));
  // A real duplicate tab waits no longer than its own four retries, whatever failed before.
  for (const before of ["", "dddd", "bdbd", failed]) {
    const times = await attempts(before + "o");
    assert.equal(times.length, before.length + 5, before);
    const wait = last(times, before.length);
    assert(wait >= 4500 && wait < 4700, `${before}: ${wait} ms.`);
  }
  // Other failures during the check, or in a tab that already held a seat, still leave a later retry.
  for (const [script, first] of [
    [failed + "od", 16],
    [failed + "ob", 16],
    ["odobodob", 0],
    ["s" + "d".repeat(15) + "o", 16],
  ] as const) {
    const times = await attempts(script);
    assert(last(times, first) > 3000, script);
    assert(times.length <= 38, `${script}: ${times.length} attempts.`);
  }
}

/** Lose a player's network without a close event, reload the page and wait for the same seat. */
export async function silentReturn(browser: Browser, host: Host) {
  const { server, sockets, rooms } = host;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  // The proxy can stop forwarding while the host's end stays open, as after a real network loss.
  const links = new Set<{ client: Socket; upstream: Socket }>();
  const proxy = createServer(client => {
    const upstream = connect(port, "127.0.0.1");
    const link = { client, upstream };
    links.add(link);
    client.on("data", data => links.has(link) && upstream.write(data));
    upstream.on("data", data => links.has(link) && client.write(data));
    client.on("close", () => links.has(link) && upstream.destroy());
    upstream.on("close", () => client.destroy());
    for (const socket of [client, upstream]) socket.on("error", () => socket.destroy());
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const lost: Socket[] = [];
  const pages: Page[] = [];
  try {
    for (const origin of [proxy.address() as AddressInfo, { port }]) {
      const page = await browser.newPage({ hasTouch: true });
      page.setDefaultTimeout(45_000);
      pages.push(page);
      await page.goto(`http://127.0.0.1:${origin.port}/`);
    }
    const [a, b] = pages;
    assert(a && b);
    await a.getByRole("button", { name: "Create room" }).click();
    await b.locator("#invite").fill(await a.getByRole("textbox", { name: "Invite code" }).inputValue());
    await b.getByRole("button", { name: "Join room" }).click();
    for (const page of pages) await roomButton(page).waitFor();
    const before = rooms.list()[0];
    assert(before);
    for (const { client, upstream } of links) {
      lost.push(upstream);
      client.destroy();
    }
    links.clear();
    assert.equal(rooms.list()[0]?.phase, "playing");
    await a.reload();
    // The lobby must recover by itself, before the 15-second heartbeat.
    for (const page of pages) await roomButton(page).waitFor();
    const after = rooms.list()[0];
    assert.equal(after?.roomId, before.roomId);
    assert.deepEqual(after.connected, [true, true]);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    for (const { client, upstream } of links) for (const socket of [client, upstream]) socket.destroy();
    for (const socket of lost) socket.destroy();
    proxy.close();
    await rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}

/** Check browser lifecycle transitions that a raw socket test cannot represent. */
export async function roomTabs(a: Page, b: Page, host: Host) {
  const hand = (p: Page) => p.locator("#hand button").allTextContents();
  const player = await hand(a);
  const other = await hand(b);
  const room = host.rooms.list()[0]?.roomId;
  assert(room);

  // The reference captures the last visible tick when the player opens the menu.
  await roomButton(a).click();
  await lobby(a).getByText("Match reference").click();
  const reference = lobby(a).locator("code");
  const text = await reference.innerText();
  const report = JSON.parse(text);
  assert.deepEqual(Object.keys(report).sort(), ["roomId", "tick"]);
  assert.equal(report.roomId, room);
  assert(Number.isSafeInteger(report.tick) && report.tick >= 0);
  const afterMenu = host.rooms.list()[0]?.tick;
  assert(afterMenu !== undefined && afterMenu >= report.tick);
  await a.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  });
  await a.getByRole("button", { name: "Copy reference" }).click();
  await lobby(a).getByText("Select and copy the reference").waitFor();
  assert.equal(await reference.innerText(), text);
  await a.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          document.body.dataset.clipboard = value;
        },
      },
      configurable: true,
    });
  });
  await lobby(a).getByText("Select and copy the reference").click();
  await lobby(a).getByText("Copied").waitFor();
  assert.equal(await a.evaluate(() => document.body.dataset.clipboard), text);
  await a.getByRole("button", { name: "Back to game" }).click();

  // A duplicate tab can inherit session storage. It must never see the live hand.
  const next = a.waitForEvent("popup");
  await a.evaluate(() => {
    window.open(location.href);
  });
  const copy = await next;
  try {
    copy.setDefaultTimeout(45_000);
    await lobby(copy)
      .getByText(/still in use, perhaps in another tab/)
      .waitFor();
    assert.deepEqual(await hand(copy), []);
    await copy.getByRole("button", { name: "Return to lobby" }).click();
    await copy.getByRole("button", { name: "Create room" }).waitFor();
    assert(await copy.evaluate(() => !sessionStorage.getItem("simwren.seat:/")));
    assert(await a.evaluate(() => !!sessionStorage.getItem("simwren.seat:/")));
  } finally {
    await copy.close();
  }

  await b.goto("about:blank");
  await lobby(a).getByText("Match paused").waitFor();
  await b.goBack();
  for (const page of [a, b]) await roomButton(page).waitFor();
  assert.deepEqual(await hand(a), player);
  assert.deepEqual(await hand(b), other);
  assert.equal(host.rooms.list()[0]?.roomId, room);
  assert(host.rooms.close(room));
  for (const page of [a, b]) await lobby(page).getByText("A player ended the match.").waitFor();

  // Start a new game with browser storage unavailable in the guest tab.
  await b.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
  });
  await b.reload();
  await a.getByRole("button", { name: "Create room" }).click();
  const field = a.getByRole("textbox", { name: "Invite code" });
  const code = await field.inputValue();
  await a.reload();
  assert((await field.inputValue()) === code);
  await b.locator("#invite").fill(code);
  await b.getByRole("button", { name: "Join room" }).tap();
  for (const page of [a, b]) await roomButton(page).waitFor();
  const before = await hand(b);
  await b.locator("#hand button").first().tap();
  await b.locator("#prompt").filter({ hasText: "locked" }).waitFor();
  await b.context().setOffline(true);
  try {
    await lobby(a).getByText("Match paused").waitFor();
    await lobby(b).getByText("Offline").waitFor();
  } finally {
    await b.context().setOffline(false);
  }
  for (const page of [a, b]) await roomButton(page).waitFor();
  assert.deepEqual(await hand(b), before);
  assert.equal(await b.locator("#hand .chosen").textContent(), before[0]);
  await b.context().setOffline(true);
  try {
    await lobby(b).getByText("Offline").waitFor();
    await b.getByRole("button", { name: "Return to lobby" }).tap();
    await b.getByRole("button", { name: "Create room" }).waitFor();
    // A game may dispose a lobby and mount another in this document.
    const count = await lobby(b).count();
    await b.evaluate(async () => {
      const entry = "/src/client/connection.js";
      const { connect }: typeof import("../src/client/lobby.ts") = await import(entry);
      for (let attempt = 0; attempt < 2; attempt++) {
        const client = connect(
          () => {},
          () => {},
        );
        client.close();
      }
    });
    assert.equal(await lobby(b).count(), count);
    await b.getByRole("button", { name: "Create room" }).waitFor();
    assert.deepEqual(await hand(b), []);
  } finally {
    await b.context().setOffline(false);
  }
}

async function endMatch(a: Page, b: Page) {
  await roomButton(a).click();
  await a.getByRole("button", { name: "End match" }).click();
  await lobby(a).getByText("Any unsaved progress will be lost.").waitFor();
  await a.getByRole("button", { name: "End for everyone" }).click();
  for (const page of [a, b]) await lobby(page).getByText("A player ended the match.").waitFor();
}

/**
 * Check profile keys in the lobby on a Seed Dash host with saves. Each page has its own
 * browser context, so each has its own local storage and profile.
 */
export async function savedProfiles(a: Page, b: Page, host: Host, storage: { fail: boolean }) {
  const profile = (page: Page) => page.evaluate(() => localStorage.getItem("simwren.profile:/"));
  // Record the admission request of each new socket. Never print it: it holds a secret.
  const sent: { page: Page; request: Record<string, unknown> }[] = [];
  const watch = (page: Page) =>
    page.on("websocket", socket => {
      let first = true;
      socket.on("framesent", ({ payload }) => {
        if (first) sent.push({ page, request: JSON.parse(String(payload)) });
        first = false;
      });
    });
  watch(a);
  watch(b);
  const requests = (page: Page) => sent.filter(entry => entry.page === page).map(entry => entry.request);

  const keys = [await profile(a), await profile(b)];
  for (const [index, page] of [a, b].entries()) {
    const key = keys[index];
    assert(key && /^[\w-]{43}$/.test(key));
    assert(
      await page.evaluate(
        value =>
          sessionStorage.getItem("simwren.seat:/") !== value && !document.body.textContent?.includes(value),
        key,
      ),
    );
  }
  assert.notEqual(keys[0], keys[1]);

  // The guest scores one point. A reload resumes with the seat token only.
  await b.locator("#sky").filter({ hasText: "you" }).waitFor();
  await b.locator("canvas").tap();
  for (const page of [a, b]) await page.locator("#sky").filter({ hasText: "· 1" }).waitFor();
  await b.reload();
  await roomButton(b).waitFor();
  const resume = requests(b).at(-1);
  assert.equal(resume?.type, "resume");
  assert.equal("profile" in (resume ?? {}), false);

  // A new room sends each stored key on create and join and restores the saved score.
  await endMatch(a, b);
  sent.length = 0;
  await invite(a, b);
  assert.deepEqual(requests(a), [{ type: "create", profile: keys[0] }]);
  assert.deepEqual(
    requests(b).map(request => request.profile),
    [keys[1]],
  );
  for (const page of [a, b]) await page.locator("#sky").filter({ hasText: "· 1" }).waitFor();

  // A second tab with the same profile gets the in-use message and no stale resume.
  // A popup shares local storage. Clear its copy of the seat token before the lobby loads.
  await a.context().addInitScript(() => {
    if (window.opener) sessionStorage.clear();
  });
  const popup = a.waitForEvent("popup");
  await a.evaluate(() => {
    window.open(location.href);
  });
  const copy = await popup;
  try {
    copy.setDefaultTimeout(5000);
    await copy.getByRole("button", { name: "Create room" }).click();
    await lobby(copy)
      .getByText(/still in use, perhaps in another tab/)
      .waitFor();
    await copy.getByRole("button", { name: "Create room" }).waitFor();
    assert.equal(await copy.getByRole("button", { name: "Retry now" }).count(), 0);
    assert(await copy.evaluate(() => !sessionStorage.getItem("simwren.seat:/")));
  } finally {
    await copy.close();
  }

  // A storage outage has its own message.
  await endMatch(a, b);
  storage.fail = true;
  await b.getByRole("button", { name: "Create room" }).click();
  await lobby(b).getByText("The host could not load your saved progress. Try again in a moment.").waitFor();
  storage.fail = false;

  // The lobby ignores an invalid stored value and keeps the new key from the host.
  await a.evaluate(() => localStorage.setItem("simwren.profile:/", "not a profile key"));
  sent.length = 0;
  await invite(a, b);
  assert.deepEqual(requests(a), [{ type: "create" }]);
  const replaced = await profile(a);
  assert(replaced && /^[\w-]{43}$/.test(replaced) && replaced !== keys[0]);

  // Denied storage still admits the player, with a new profile for each room.
  await endMatch(a, b);
  await b.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
  });
  await b.reload();
  sent.length = 0;
  await invite(a, b);
  assert.deepEqual(
    requests(b).map(request => request.type + ("profile" in request ? "+profile" : "")),
    ["join"],
  );
  assert.equal(host.rooms.list().length, 1);
}

/** Share, open and paste invite links. Check that a link never joins by itself or replaces a seat. */
export async function inviteLinks(browser: Browser, host: Host) {
  const { server, sockets, rooms } = host;
  const requests: string[] = [];
  server.on("request", request => requests.push(request.url + " " + request.headers.referer));
  server.on("upgrade", request => requests.push(String(request.url)));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const codes: string[] = [];
  const errors: string[] = [];
  const pages: Page[] = [];
  /** Each page has its own browser context, so it has its own storage. */
  async function open(address: string, setup?: () => void) {
    const page = await browser.newPage({ viewport: { width: 360, height: 640 }, hasTouch: true });
    pages.push(page);
    page.setDefaultTimeout(45_000);
    page.on("pageerror", error => errors.push(error.message));
    if (setup) await page.addInitScript(setup);
    await page.goto(address);
    await lobby(page).waitFor();
    return page;
  }
  const field = (page: Page) => page.locator("#invite");
  const detail = (page: Page, text: string) =>
    lobby(page).getByRole("status").filter({ hasText: text }).waitFor();
  const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
  const recorded = (page: Page) => page.evaluate(() => document.body.dataset.sent);
  const hash = (page: Page) => new URL(page.url()).hash;
  async function create(page: Page) {
    await press(page, "Create room");
    const value = await page.getByRole("textbox", { name: "Invite code" }).inputValue();
    const code = value.replaceAll(" ", "");
    assert.match(code, /^[A-HJ-NP-Z2-9]{12}$/);
    codes.push(code);
    return { code, value };
  }
  async function fits(page: Page) {
    for (const [width, height] of [
      [360, 640],
      [844, 390],
    ] as const) {
      await page.setViewportSize({ width, height });
      const spare = await lobby(page).evaluate(node => [
        node.clientHeight - node.scrollHeight,
        node.clientWidth - node.scrollWidth,
      ]);
      assert(
        spare.every(value => value >= 0),
        `The dialog overflows at ${width}x${height}.`,
      );
      for (const button of await lobby(page).getByRole("button").all()) {
        const box = await button.boundingBox();
        assert(box && box.width >= 44 && box.height >= 44);
        assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height);
      }
    }
  }
  const leave = () => {
    for (const { roomId } of rooms.list()) rooms.close(roomId);
  };
  const noShare = () => {
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
    delete (Navigator.prototype as Partial<Navigator>).share;
    delete (navigator as Partial<Navigator>).share;
  };
  const copies = () => {
    const writeText = async (text: string) => {
      document.body.dataset.sent = text;
    };
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  };
  const denies = () => {
    const writeText = () => Promise.reject(new DOMException("Denied", "NotAllowedError"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  };
  try {
    // The link keeps the query and leaves out the sender's own fragment.
    const a = await open(url + "?mode=duel#motion=off", noShare);
    await a.evaluate(copies);
    const { code, value } = await create(a);
    await fits(a);
    await press(a, "Copy link");
    await detail(a, "Invite link copied.");
    const link = await recorded(a);
    assert.equal(link, `${url}?mode=duel#invite=${code}`);
    await press(a, "Copy code");
    await detail(a, "Invite code copied.");
    assert.equal(await recorded(a), code);

    // Without the clipboard, the player gets the selected text.
    const selected = () =>
      a.evaluate(() => {
        const field = [...document.querySelectorAll("*")]
          .map(node => node.shadowRoot?.activeElement)
          .find(node => node instanceof HTMLInputElement);
        return field?.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
      });
    for (const missing of [false, true]) {
      if (missing)
        await a.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
        });
      else await a.evaluate(denies);
      await press(a, "Copy link");
      await detail(a, "Select and copy the link.");
      assert.equal(await a.getByRole("textbox", { name: "Invite link" }).inputValue(), link);
      assert.equal(await selected(), link);
      await press(a, "Copy code");
      await detail(a, "Select and copy the code.");
      assert.equal(await selected(), value);
    }

    // The guest sees the code. The page waits for one press on Join, and other values stay.
    const b = await open(`${link?.replace("#", "#eager&")}&motion=off&note=a%20b`);
    assert.equal(hash(b), "#eager&motion=off&note=a%20b");
    assert.equal(new URL(b.url()).search, "?mode=duel");
    assert.equal(await field(b).inputValue(), value);
    await detail(b, "Your invite code is ready.");
    await fits(b);
    await b.waitForTimeout(300);
    assert.deepEqual(rooms.list()[0]?.connected, [true, false]);
    assert.equal(sockets.clients.size, 1);
    // Tab reaches the name, Create room, the field and Join room in that order.
    for (let tab = 0; tab < 4; tab++) await b.keyboard.press("Tab");
    await b.keyboard.press("Enter");
    for (const page of [a, b]) await roomButton(page).waitFor();
    assert.equal(hash(b), "#eager&motion=off&note=a%20b");

    // A saved seat wins over a link, both in the open page and after a load.
    const other = "ABCDEFGHJKLM";
    const room = rooms.list()[0]?.roomId;
    codes.push(other);
    await b.evaluate(code => {
      location.hash = "motion=off&invite=" + code;
    }, other);
    await b.waitForFunction(() => location.hash === "#motion=off");
    await b.goto("about:blank");
    await b.goto(`${url}?mode=duel#invite=${other}`);
    for (const page of [a, b]) await roomButton(page).waitFor();
    assert.equal(b.url(), url + "?mode=duel");
    assert.equal(rooms.list()[0]?.roomId, room);
    leave();
    await detail(b, "A player ended the match.");
    assert.equal(await field(b).inputValue(), "");

    // A refused seat gives way to the link.
    await b.evaluate(() => sessionStorage.setItem("simwren.seat:/", "a".repeat(43)));
    await b.goto("about:blank");
    await b.goto(`${url}#invite=${other}`);
    await field(b).waitFor();
    assert.equal(await field(b).inputValue(), "ABCD EFGH JKLM");
    assert.equal(b.url(), url);

    // A malformed fragment changes nothing.
    for (const fragment of [
      "#invite=",
      "#invite=ABCD",
      "#invite=%E0%A4%A&x",
      "#xinvite=" + other,
      "#" + other,
      "#motion=off&?invite=" + other,
    ]) {
      const page = await open(url + fragment);
      assert.equal(hash(page), fragment);
      assert.equal(await field(page).inputValue(), "");
      await detail(page, "Create a private room");
      await page.close();
    }

    // A link also works in the address bar of an open lobby and in the field.
    const c = await open(url);
    const next = await create(a);
    await c.evaluate(code => {
      location.hash = "invite=" + code.toLowerCase();
    }, next.code);
    await detail(c, "Your invite code is ready.");
    assert.equal(await field(c).inputValue(), next.value);
    assert.equal(c.url(), url);
    // The browser can keep the page and show it again. The unused code must survive that.
    const restored = c.waitForEvent("load");
    await c.evaluate(() => {
      location.hash = "motion=off";
      for (const type of ["pagehide", "pageshow"])
        dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
    });
    await restored;
    await detail(c, "Your invite code is ready.");
    assert.equal(await field(c).inputValue(), next.value);
    assert.equal(c.url(), url + "#motion=off");
    // The field owns the code, so an edit wins when the lobby shows again after a refusal.
    await field(c).fill("ABCDEFGHJKLM");
    await press(c, "Join room");
    await field(c).waitFor();
    assert.equal(await field(c).inputValue(), "ABCDEFGHJKLM");
    await field(c).fill(url + "#invite=short");
    await press(c, "Join room");
    await detail(c, "Enter all 12 characters");
    await field(c).fill(`${url}?mode=duel&${"x".repeat(60)}#motion=off&invite=${next.code}`);
    assert.equal(await field(c).inputValue(), next.value);
    await press(c, "Join room");
    for (const page of [a, c]) await roomButton(page).waitFor();
    leave();

    // The share sheet gets the link. A closed sheet does nothing. A refusal copies the link.
    const d = await open(url, () => {
      const share = async (data: ShareData) => {
        const name = document.body.dataset.refuse;
        if (name) throw new DOMException("Test", name);
        document.body.dataset.sent = data.url;
        document.body.dataset.title = data.title;
      };
      Object.defineProperty(navigator, "share", { value: share, configurable: true });
    });
    await d.evaluate(copies);
    const title = await d.title();
    const shared = `${url}#invite=${(await create(d)).code}`;
    await fits(d);
    await press(d, "Share link");
    await d.waitForFunction(link => document.body.dataset.sent === link, shared);
    // The tab label is for this player only.
    assert.equal(await d.evaluate(() => document.body.dataset.title), title);
    assert.notEqual(await d.title(), title);
    for (const name of ["AbortError", "NotAllowedError"]) {
      await d.evaluate(name => {
        document.body.dataset.sent = "";
        document.body.dataset.refuse = name;
      }, name);
      await press(d, "Share link");
      if (name === "AbortError") {
        await d.waitForTimeout(100);
        await detail(d, "Send friends the link");
        assert.equal(await recorded(d), "");
      } else {
        await detail(d, "Invite link copied.");
        assert.equal(await recorded(d), shared);
      }
    }
    await d.evaluate(denies);
    await press(d, "Share link");
    await detail(d, "Select and copy the link.");
    await press(d, "Copy code");
    await detail(d, "Select and copy the code.");

    assert(requests.length > 0);
    for (const code of codes) assert(!requests.some(text => text.toUpperCase().includes(code)));
    assert(!requests.some(text => text.includes("invite=")));
    assert.deepEqual(errors, []);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    await rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}

/** Hold the first waiting draw of a hidden tab, skip any playing frames and return the title after a pause. */
async function skippedStart(page: Page, tick: number) {
  await page.route("**/held", route =>
    route.fulfill({ contentType: "text/html", body: "<title>Held</title><body></body>" }),
  );
  await page.goto(new URL("/held", page.url()).href);
  return page.evaluate(async tick => {
    let socket: { onmessage?: (event: { data: string }) => void } = {};
    class HeldSocket {
      static OPEN = 1;
      readyState = 1;
      onmessage?: (event: { data: string }) => void;
      constructor() {
        socket = this;
      }
      send() {}
      close() {}
    }
    Object.assign(window, { WebSocket: HeldSocket });
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    sessionStorage.setItem("simwren.seat:/held", "a".repeat(43));
    const receive = (message: object) => socket.onmessage?.({ data: JSON.stringify(message) });
    const frame = (phase: string, epoch: number, tick: number, connected: boolean[]) =>
      receive({ type: "snapshot", roomId: "test", slot: 0, state: {}, phase, epoch, tick, connected });
    const entry = "/src/client/connection.js";
    const { connect }: typeof import("../src/client/lobby.ts") = await import(entry);
    let release = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const drawn: string[] = [];
    let last = () => {};
    const paused = new Promise<void>(resolve => {
      last = resolve;
    });
    const room = connect<object, object>(
      async snapshot => {
        drawn.push((snapshot as unknown as { phase: string }).phase);
        if (drawn.length === 1) await held;
        else last();
      },
      () => {},
    );
    receive({ type: "seat", roomId: "test", slot: 0, token: "a".repeat(43), reconnectMs: 60000 });
    frame("waiting", 1, 0, [true, false, false]);
    // Without a start, one of two guests joins and drops.
    if (tick) frame("playing", 2, tick, [true, true, true]);
    else frame("waiting", 2, 0, [true, true, false]);
    frame("paused", 3, tick, [true, false, !!tick]);
    release();
    await paused;
    const title = document.title;
    room.close();
    return { drawn, title, after: document.title };
  }, tick);
}

/** Check the browser tab title while a player waits. The page visibility is simulated. */
export async function tabTitles(browser: Browser, host: Host) {
  const { server, sockets, rooms } = host;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const errors: string[] = [];
  const pages: Page[] = [];
  async function open() {
    const page = await browser.newPage({ hasTouch: true });
    pages.push(page);
    page.setDefaultTimeout(45_000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    await page.locator("#invite").waitFor();
    return page;
  }
  const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
  const show = (page: Page, visible: boolean) =>
    page.evaluate(visible => {
      Object.defineProperty(document, "hidden", { value: !visible, configurable: true });
      Object.defineProperty(document, "visibilityState", {
        value: visible ? "visible" : "hidden",
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, visible);
  const rename = (page: Page, title: string) =>
    page.evaluate(title => {
      document.title = title;
    }, title);
  const status = (page: Page, text: string) => lobby(page).getByText(text).waitFor();
  const playing = (page: Page) => roomButton(page).waitFor();
  try {
    const a = await open();
    const b = await open();
    const title = await a.title();
    const name = title.replace(" · Simwren", "");
    const waiting = "Waiting · " + name;
    const started = "Your match started · " + name;
    async function create() {
      await press(a, "Create room");
      const code = await a.getByRole("textbox", { name: "Invite code" }).inputValue();
      assert.equal(await a.title(), waiting);
      return code;
    }
    async function join(code: string) {
      await b.locator("#invite").fill(code);
      await press(b, "Join room");
    }
    const close = () => {
      for (const { roomId } of rooms.list()) rooms.close(roomId);
    };
    async function closed(page: Page) {
      await status(page, "A player ended the match.");
      assert.equal(await page.title(), title);
      await lobby(page).getByRole("heading", { name, exact: true }).waitFor();
    }

    // The label stays while the player looks at the waiting tab and goes away again.
    let code = await create();
    for (const visible of [false, true, false]) {
      await show(a, visible);
      assert.equal(await a.title(), waiting);
    }
    // A match that starts during an outage of the hidden tab is still news.
    await a.context().setOffline(true);
    try {
      await status(a, "Offline");
      assert.equal(await a.title(), waiting);
      await join(code);
      await status(b, "Waiting for players");
      assert.equal(await b.title(), waiting);
    } finally {
      await a.context().setOffline(false);
    }
    for (const page of [a, b]) await playing(page);
    assert.equal(await a.title(), started);
    // The guest saw the start, so the guest's title is back.
    assert.equal(await b.title(), title);
    // A later outage of either player keeps the news.
    // Refuse the retries until the check ends, so a slow computer cannot miss the outage.
    const accepts = sockets.shouldHandle;
    sockets.shouldHandle = () => false;
    try {
      for (const socket of sockets.clients) socket.terminate();
      await status(a, "Reconnecting");
      assert.equal(await a.title(), started);
    } finally {
      sockets.shouldHandle = accepts;
    }
    for (const page of [a, b]) await playing(page);
    assert.equal(await a.title(), started);
    await b.context().setOffline(true);
    try {
      await status(a, "Match paused");
      assert.equal(await a.title(), started);
      // The player returns to a paused match.
      await show(a, true);
      assert.equal(await a.title(), title);
      await show(a, false);
    } finally {
      await b.context().setOffline(false);
    }
    // The player already saw the match, so the guest's return is not news.
    for (const page of [a, b]) await playing(page);
    assert.equal(await a.title(), title);
    close();
    for (const page of [a, b]) await closed(page);

    // The guest ends the match before the player returns.
    await show(a, true);
    code = await create();
    await show(a, false);
    await join(code);
    for (const page of [a, b]) await playing(page);
    assert.equal(await a.title(), started);
    await endMatch(b, a);
    for (const page of [a, b]) await closed(page);
    await show(a, true);
    assert.equal(await a.title(), title);

    // The match starts in a visible tab. A later change of tab adds no label.
    await join(await create());
    await playing(a);
    assert.equal(await a.title(), title);
    await show(a, false);
    assert.equal(await a.title(), title);
    await show(a, true);
    close();
    for (const page of [a, b]) await closed(page);

    // The player closes the waiting room, and then the room closes by itself.
    await create();
    await press(a, "Close room");
    await press(a, "End for everyone");
    await closed(a);
    await create();
    await show(a, false);
    close();
    await closed(a);
    await show(a, true);

    // The player gives up a seat while offline.
    await create();
    await a.context().setOffline(true);
    try {
      await status(a, "Offline");
      await press(a, "Return to lobby");
      assert.equal(await a.title(), title);
    } finally {
      await a.context().setOffline(false);
    }
    close();

    // A title from the game stays, both before and after the start.
    code = await create();
    await rename(a, "Level 2");
    await show(a, false);
    await join(code);
    for (const page of [a, b]) await playing(page);
    assert.equal(await a.title(), "Level 2");
    await show(a, true);
    assert.equal(await a.title(), "Level 2");
    close();
    for (const page of [a, b]) await status(page, "A player ended the match.");
    assert.equal(await a.title(), "Level 2");
    await rename(a, title);
    code = await create();
    await show(a, false);
    await join(code);
    for (const page of [a, b]) await playing(page);
    assert.equal(await a.title(), started);
    await rename(a, "Level 3");
    await show(a, true);
    assert.equal(await a.title(), "Level 3");
    close();
    for (const page of [a, b]) await status(page, "A player ended the match.");

    // The next wait labels the new title. A page without a title gets one label and no leftover.
    await rename(a, "");
    await press(a, "Create room");
    await a.getByRole("textbox", { name: "Invite code" }).waitFor();
    assert.equal(await a.title(), "Waiting · Private room");
    await a.evaluate(() => {
      dispatchEvent(new PageTransitionEvent("pagehide"));
    });
    assert.equal(await a.title(), "");
    assert.equal(await lobby(a).count(), 0);

    // A slow draw hides the start. The pause after it still counts, but a pause before a start does not.
    for (const [tick, label] of [
      [5, "Your match started · Held"],
      [0, "Waiting · Held"],
    ] as const)
      assert.deepEqual(await skippedStart(b, tick), {
        drawn: ["waiting", "paused"],
        title: label,
        after: "Held",
      });
    assert.deepEqual(errors, []);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    await rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}

/** The creator goes away before the start. A guest waits and leaves, and the next guest still gets a match. */
export async function waitingRoom(browser: Browser, host: Host) {
  const { server, sockets, rooms } = host;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const errors: string[] = [];
  const pages: Page[] = [];
  async function open() {
    const page = await browser.newPage({ viewport: { width: 844, height: 390 } });
    pages.push(page);
    page.setDefaultTimeout(45_000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    return page;
  }
  const button = (page: Page, name: string) => lobby(page).getByRole("button", { name, exact: true });
  const heading = (page: Page, name: string) => lobby(page).getByRole("heading", { name }).waitFor();
  async function join(page: Page, code: string) {
    await page.locator("#invite").fill(code);
    await button(page, "Join room").click();
  }
  try {
    const a = await open();
    const b = await open();
    const title = await b.title();
    await button(a, "Create room").click();
    const code = await a.getByRole("textbox", { name: "Invite code" }).inputValue();
    // The creator closes the room for everyone, so that text stays.
    await button(a, "Close room").click();
    await lobby(a)
      .getByText(/closes the room for everyone/)
      .waitFor();
    await button(a, "Cancel").click();
    const { roomId } = rooms.list()[0] ?? {};
    assert(roomId);
    await a.context().setOffline(true);
    try {
      await heading(a, "Offline");
      await join(b, code);
      await heading(b, "Waiting for players");
      assert.equal(await button(b, "Close room").count(), 0);
      // Leave by keyboard only. The first press of Tab goes to the safe choice.
      await button(b, "Leave room").press("Enter");
      await heading(b, "Leave this room?");
      assert(!(await lobby(b).innerText()).includes("everyone"));
      await b.keyboard.press("Tab");
      await b.keyboard.press("Enter");
      await heading(b, "Waiting for players");
      await button(b, "Leave room").press("Enter");
      await b.keyboard.press("Tab");
      await b.keyboard.press("Tab");
      await b.keyboard.press("Enter");
      await lobby(b).getByText("You left the room.").waitFor();
      assert.equal(await b.title(), title);
      assert(await b.evaluate(() => !sessionStorage.getItem("simwren.seat:/")));
      assert.equal(rooms.list()[0]?.roomId, roomId);
      // The same invite admits the next guest, who reloads while the creator is still away.
      const c = await open();
      await join(c, code);
      await heading(c, "Waiting for players");
      await c.reload();
      await heading(c, "Waiting for players");
      await button(c, "Leave room").waitFor();
    } finally {
      await a.context().setOffline(false);
    }
    const c = pages[2];
    assert(c);
    for (const page of [a, c]) await roomButton(page).waitFor();
    assert.deepEqual(rooms.list()[0]?.connected, [true, true]);
    assert.equal(rooms.list()[0]?.roomId, roomId);
    // After the start, a guest again ends the match for everyone.
    await endMatch(c, a);

    // Delay the host's messages, so the guest answers from an old view of the room.
    const d = await open();
    let hold = false;
    let link: WebSocketRoute | undefined;
    const held: (() => void)[] = [];
    await d.routeWebSocket("**/play", route => {
      link = route;
      const upstream = route.connectToServer();
      upstream.onMessage(data => {
        if (hold) held.push(() => route.send(data));
        else route.send(data);
      });
      upstream.onClose((code, reason) => {
        if (hold) held.push(() => void route.close({ code, reason }));
        else void route.close({ code, reason });
      });
    });
    await d.reload();
    async function leaveLate() {
      await button(a, "Create room").click();
      const code = await a.getByRole("textbox", { name: "Invite code" }).inputValue();
      await a.context().setOffline(true);
      await heading(a, "Offline");
      await join(d, code);
      await button(d, "Leave room").click();
      hold = true;
    }
    async function reached(check: () => boolean) {
      const deadline = Date.now() + 8000;
      while (!check()) {
        assert(Date.now() < deadline, "The host did not reach the expected state.");
        await d.waitForTimeout(20);
      }
    }
    const full = () => rooms.list()[0]?.connected.every(Boolean) === true;
    try {
      // The match starts before the request arrives. The guest is still in it and can play.
      await leaveLate();
      await a.context().setOffline(false);
      await reached(full);
      await button(d, "Leave room").click();
      await heading(d, "Leaving");
      hold = false;
      for (const message of held.splice(0)) message();
      for (const page of [a, d]) await roomButton(page).waitFor();
      assert.equal(await lobby(d).isVisible(), false);
      assert(full());
      // The guest kept the token, so a reload returns to the same match.
      await d.reload();
      for (const page of [a, d]) await roomButton(page).waitFor();
      await endMatch(d, a);

      // The host frees the seat, but the connection drops before the guest hears it.
      await leaveLate();
      await button(d, "Leave room").click();
      await heading(d, "Leaving");
      await reached(() => rooms.list()[0]?.connected.some(Boolean) === false);
      hold = false;
      held.length = 0;
      await link?.close({ code: 3001 });
      await lobby(d).getByText("You left the room.").waitFor();
      assert.equal(rooms.list().length, 1);
    } finally {
      await a.context().setOffline(false);
    }
    assert.deepEqual(errors, []);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    await rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}

/** Follow the players of a room with more than two seats, first with fixed seats and then with an open roster. */
export async function lobbyCount(browser: Browser) {
  const page = `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width"><title>Four</title>
    <script type="importmap">{"imports":{"simwren/client":"/simwren-client.js"}}</script>
    <script type="module">
      import { connect } from "simwren/client";
      connect(({ state, names }) => {
        document.body.dataset.tick = state;
        document.body.dataset.names = JSON.stringify(names ?? null);
      }, () => {});
    </script><body></body></html>`;
  const game = (slots: number): Game<number, 0> => ({
    slots,
    tickMs: 50,
    initial: () => 0,
    accepts: (value): value is 0 => value === 0,
    step: tick => tick + 1,
  });
  const files = {
    "/": ["text/html", new TextEncoder().encode(page)] as [string, Uint8Array],
    ...roomClientFiles(),
  };
  const errors: string[] = [];
  const status = (page: Page) => lobby(page).locator("p");
  const says = (page: Page, text: string) =>
    status(page)
      .filter({ hasText: new RegExp(`^\\s*${text}\\s*$`) })
      .waitFor();
  const button = (page: Page, name: string) => lobby(page).getByRole("button", { name, exact: true });
  const focused = (page: Page) =>
    page.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.textContent);
  /** Record each change of the text that a screen reader announces. */
  const listen = (page: Page) =>
    lobby(page)
      .locator("#roster")
      .evaluate(node => {
        const heard: (string | null)[] = [];
        new MutationObserver(changes => {
          for (const _ of changes) heard.push(node.textContent);
        }).observe(node, { childList: true, characterData: true, subtree: true });
        Object.assign(window, { heard });
      });
  const heard = (page: Page) => page.evaluate(() => (window as unknown as { heard: string[] }).heard);
  async function fits(page: Page) {
    const size = page.viewportSize();
    assert(size);
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [844, 390],
    ] as const) {
      await page.setViewportSize({ width, height });
      const spare = await lobby(page).evaluate(node => [
        node.clientHeight - node.scrollHeight,
        node.clientWidth - node.scrollWidth,
      ]);
      assert(
        spare.every(value => value >= 0),
        `The dialog overflows at ${width}x${height}: ${spare}.`,
      );
    }
    await page.setViewportSize(size);
  }
  async function room(
    host: Pick<Host, "server" | "sockets" | "rooms">,
    check: (open: () => Promise<Page>) => Promise<void>,
  ) {
    const { server, sockets, rooms } = host;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const pages: Page[] = [];
    try {
      await check(async () => {
        const viewport = pages.length % 2 ? { width: 390, height: 844 } : { width: 1280, height: 720 };
        const page = await browser.newPage({ viewport });
        pages.push(page);
        page.setDefaultTimeout(45_000);
        page.on("pageerror", error => errors.push(error.message));
        // The copy must work without a clipboard permission.
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
          delete (Navigator.prototype as Partial<Navigator>).share;
          delete (navigator as Partial<Navigator>).share;
          const writeText = async () => {};
          Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
        });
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
  }
  async function create(page: Page) {
    await button(page, "Create room").click();
    return page.getByRole("textbox", { name: "Invite code" }).inputValue();
  }
  async function join(page: Page, code: string) {
    await page.locator("#invite").fill(code);
    await button(page, "Join room").click();
  }

  await room(createRoomHost(game(4), files), async open => {
    const a = await open();
    const b = await open();
    const c = await open();
    const d = await open();
    const code = await create(a);
    await says(
      a,
      "1 of 4 players is here. You are player 1. Send friends the link, or the code if they have the game open.",
    );
    await fits(a);
    await listen(a);
    await button(a, "Copy link").press("Enter");
    await says(a, "1 of 4 players is here. You are player 1. Invite link copied.");
    await join(b, code);
    await says(b, "2 of 4 players are here. You are player 2. Play starts when everyone joins.");
    await fits(b);
    // A join keeps the copy result, the focus and the time.
    await says(a, "2 of 4 players are here. You are player 1. Invite link copied.");
    assert.equal(await focused(a), "Copy link");
    await lobby(a).getByRole("timer").waitFor();
    // A question stays open while another player joins. The answer then shows the new count.
    await button(b, "Leave room").click();
    await join(c, code);
    await says(a, "3 of 4 players are here. You are player 1. Invite link copied.");
    await says(b, "You give up your seat.");
    await button(b, "Cancel").click();
    await says(b, "3 of 4 players are here. You are player 2. Play starts when everyone joins.");
    // A drop before the start lowers the count. A reload brings the player back to the same seat.
    await c.context().setOffline(true);
    await lobby(c).getByText("Offline").waitFor();
    await says(a, "2 of 4 players are here. You are player 1. Invite link copied.");
    await c.context().setOffline(false);
    await says(c, "3 of 4 players are here. You are player 3. Play starts when everyone joins.");
    await c.reload();
    await says(c, "3 of 4 players are here. You are player 3. Play starts when everyone joins.");
    await says(a, "3 of 4 players are here. You are player 1. Invite link copied.");
    assert.equal(await focused(a), "Copy link");
    // The clock runs, but the live text changes only with the players.
    const time = await lobby(a).getByRole("timer").textContent();
    assert(time);
    await lobby(a).getByRole("timer").filter({ hasNotText: time }).waitFor();
    const texts = await heard(a);
    assert(texts.length >= 4);
    for (const [i, text] of texts.entries()) assert.notEqual(text, texts[i - 1]);
    await join(d, code);
    const players = [a, b, c, d];
    for (const page of players) await roomButton(page).waitFor();
    await roomButton(a).click();
    await says(a, "4 of 4 players are here. You are player 1.");
    await button(a, "Back to game").click();

    // Name one player, then two. The pause keeps the focus on the button.
    await c.context().setOffline(true);
    for (const page of [a, b, d])
      await says(page, "Player 3 lost connection. Play resumes when they return.");
    await fits(b);
    await button(a, "Close room").focus();
    await b.context().setOffline(true);
    for (const page of [a, d])
      await says(page, "Players 2 and 3 lost connection. Play resumes when they return.");
    assert.equal(await focused(a), "Close room");
    await c.context().setOffline(false);
    for (const page of [a, c, d])
      await says(page, "Player 2 lost connection. Play resumes when they return.");
    await b.context().setOffline(false);
    for (const page of players) await roomButton(page).waitFor();
  });

  // An open roster plays on. The open menu follows the players on each change and keeps its buttons.
  await room(createRoomHost(game(8), files, { roster: state => state }), async open => {
    const a = await open();
    await button(a, "Create room").click();
    await roomButton(a).click();
    await says(a, "1 of 8 players is here. You are player 1.");
    const code = await a.getByRole("textbox", { name: "Invite code" }).inputValue();
    await fits(a);
    await listen(a);
    await button(a, "Copy link").press("Enter");
    await says(a, "1 of 8 players is here. Invite link copied.");
    const b = await open();
    await join(b, code);
    await roomButton(b).waitFor();
    await says(a, "2 of 8 players are here. Invite link copied.");
    const tick = await a.evaluate(() => Number(document.body.dataset.tick));
    await a.waitForFunction(tick => Number(document.body.dataset.tick) > tick + 5, tick);
    assert.equal(await focused(a), "Copy link");
    await b.context().setOffline(true);
    await says(a, "1 of 8 players is here. Invite link copied.");
    await b.context().setOffline(false);
    await roomButton(b).waitFor();
    await says(a, "2 of 8 players are here. Invite link copied.");
    assert.deepEqual(await heard(a), [
      "2 of 8 players are here.",
      "1 of 8 players is here.",
      "2 of 8 players are here.",
    ]);
    await button(a, "Back to game").click();
    await roomButton(a).waitFor();
    assert.equal(await lobby(a).isVisible(), false);

    // A guest leaves by keyboard. The open menu of the creator stays, and the freed seat works at once.
    const stored = (page: Page) => page.evaluate(() => sessionStorage.getItem("simwren.seat:/"));
    await roomButton(a).click();
    await roomButton(b).click();
    assert.equal(await button(b, "End match").count(), 0);
    await button(b, "Leave room").press("Enter");
    await says(b, "You give up your seat. The others keep playing.");
    await fits(b);
    await b.keyboard.press("Tab");
    await b.keyboard.press("Enter");
    await roomButton(b).click();
    await button(b, "Leave room").press("Enter");
    await b.keyboard.press("Tab");
    await b.keyboard.press("Tab");
    await b.keyboard.press("Enter");
    await says(b, "You left the room.");
    assert.equal(await stored(b), null);
    await says(a, "1 of 8 players is here. You are player 1.");
    await b.reload();
    await button(b, "Create room").waitFor();
    await join(b, code);
    await roomButton(b).waitFor();
    await says(a, "2 of 8 players are here. You are player 1.");

    // The creator leaves. The guest plays on, and the next player gets the first seat and the invite.
    await button(a, "End match").waitFor();
    await button(a, "Leave room").click();
    await button(a, "Leave room").click();
    await says(a, "You left the room.");
    await roomButton(b).click();
    await says(b, "1 of 8 players is here. You are player 2.");
    await join(a, code);
    await roomButton(a).click();
    await says(a, "2 of 8 players are here. You are player 1.");
    await a.getByRole("textbox", { name: "Invite code" }).waitFor();

    // The connection ends before the host answers. The player still left, so the page does not resume.
    await button(b, "Leave room").click();
    await b.evaluate(() => {
      const { send } = WebSocket.prototype;
      WebSocket.prototype.send = function (data) {
        if (String(data) === '{"type":"release"}') this.close();
        else send.call(this, data);
      };
    });
    await button(b, "Leave room").click();
    await says(b, "You left the room.");
    assert.equal(await stored(b), null);

    // The host never acts on the request but keeps sending frames. They must not extend the wait.
    const c = await open();
    await join(c, code);
    await roomButton(c).click();
    await button(c, "Leave room").click();
    await c.evaluate(() => {
      const { send } = WebSocket.prototype;
      WebSocket.prototype.send = function (data) {
        if (String(data) !== '{"type":"release"}') send.call(this, data);
      };
    });
    await button(c, "Leave room").click();
    await says(c, "Giving up your seat…");
    const asked = await c.evaluate(() => Number(document.body.dataset.tick));
    await c.waitForFunction(tick => Number(document.body.dataset.tick) > tick + 5, asked);
    assert.equal(await stored(c), null);
    await says(c, "You left the room.");
    await button(c, "Create room").waitFor();
  });

  // The creator removes a player by name. The list follows the players, and the old invite stops working.
  await room(createRoomHost(game(8), files, { roster: state => state }), async open => {
    const [a, b, c, d] = await Promise.all(Array.from({ length: 4 }, open));
    assert(a && b && c && d);
    const long = "Wolfgang Amadeus Moz";
    const rows = () => lobby(a).locator(".player span").allInnerTexts();
    const list = async (expected: string[]) => {
      const wait = Date.now() + 45_000;
      while (JSON.stringify(await rows()) !== JSON.stringify(expected)) {
        assert(Date.now() < wait, `The list shows ${await rows()}`);
        await a.waitForTimeout(20);
      }
    };
    const lead = `\u2068${long}\u2069`;
    await button(a, "Create room").click();
    await roomButton(a).click();
    const code = await a.getByRole("textbox", { name: "Invite code" }).inputValue();
    await button(a, "Players").click();
    await says(a, "1 of 8 players is here.");
    await list([]);
    await b.getByRole("textbox", { name: "Your name (optional)" }).fill(long);
    await join(b, code);
    await roomButton(b).waitFor();
    await list([lead]);
    await join(c, code);
    await roomButton(c).waitFor();
    await list([lead, "Player 3"]);
    await fits(a);
    await roomButton(b).click();
    assert.equal(await button(b, "Players").count(), 0);

    // The focus stays on the same player while others come and go.
    await button(a, "Remove Player 3").focus();
    const label = () =>
      a.evaluate(() => document.activeElement?.shadowRoot?.activeElement?.getAttribute("aria-label"));
    await join(d, code);
    await list([lead, "Player 3", "Player 4"]);
    assert.equal(await label(), "Remove Player 3");
    await b.context().setOffline(true);
    await list([`${lead} (away)`, "Player 3", "Player 4"]);
    assert.equal(await label(), "Remove Player 3");
    await b.context().setOffline(false);
    await list([lead, "Player 3", "Player 4"]);

    // If the seat could have a new owner, the open question goes away.
    await a.keyboard.press("Enter");
    await lobby(a).getByRole("heading", { name: "Remove player 3?" }).waitFor();
    await fits(a);
    await roomButton(d).click();
    await button(d, "Leave room").click();
    await button(d, "Leave room").click();
    await says(d, "You left the room.");
    await lobby(a).getByRole("heading", { name: "Remove player 3?" }).waitFor();
    await roomButton(c).click();
    await button(c, "Leave room").click();
    await button(c, "Leave room").click();
    await says(a, "2 of 8 players are here. The players changed. Choose again.");
    await list([lead]);

    // Remove by keyboard only. The first press of Tab goes to the safe choice.
    await button(a, `Remove ${lead}`).press("Enter");
    await says(a, "They lose the seat, and you get a new invite.");
    await fits(a);
    await a.keyboard.press("Tab");
    assert.equal(await focused(a), "Cancel");
    await a.keyboard.press("Tab");
    await a.keyboard.press("Enter");
    await says(b, "The host removed you from this room.");
    assert.equal(await b.evaluate(() => sessionStorage.getItem("simwren.seat:/")), null);
    await says(a, "1 of 8 players is here. The old invite no longer works. Room options shows the new one.");
    await list([]);
    await fits(a);
    await b.reload();
    await button(b, "Create room").waitFor();
    await join(b, code);
    await says(b, "This code is invalid, full or no longer active. Ask for a new invite.");
    await button(a, "Back").click();
    const fresh = await a.getByRole("textbox", { name: "Invite code" }).inputValue();
    assert.notEqual(fresh, code);
    await join(b, fresh);
    await roomButton(b).waitFor();
    // A reload shows the new invite too.
    await a.reload();
    await roomButton(a).click();
    assert.equal(await a.getByRole("textbox", { name: "Invite code" }).inputValue(), fresh);
    await button(a, "Back to game").click();
    await roomButton(a).waitFor();
  });

  // Two seats need no number. Many absent players need a short text.
  await room(createRoomHost(game(2), files), async open => {
    const a = await open();
    const b = await open();
    const code = await create(a);
    await says(a, "Send friends the link, or the code if they have the game open.");
    await join(b, code);
    for (const page of [a, b]) await roomButton(page).waitFor();
    await b.context().setOffline(true);
    await says(a, "The other player lost connection. Play resumes when they return.");
    await b.context().setOffline(false);
    for (const page of [a, b]) await roomButton(page).waitFor();
    await roomButton(b).click();
    await says(b, "You are player 2.");
  });
  await room(createRoomHost(game(9), files), async open => {
    const [a, ...others] = await Promise.all(Array.from({ length: 9 }, open));
    assert(a);
    const code = await create(a);
    for (const page of others) await join(page, code);
    for (const page of [a, ...others]) await roomButton(page).waitFor();
    for (const page of others.slice(0, 7)) await page.context().setOffline(true);
    await lobby(a)
      .getByText(/^Players (\d, ){5}\d and \d lost connection\.$/)
      .waitFor();
    await fits(a);
    await others[7]?.context().setOffline(true);
    await says(a, "8 of 9 players lost connection. Play resumes when they return.");
    await fits(a);
  });

  // The lobby isolates a name, so a right-to-left one cannot reorder the text.
  const isolated = (name: string) => `\u2068${name}\u2069`;
  const nameField = (page: Page) => page.getByRole("textbox", { name: "Your name (optional)" });
  const drawn = (page: Page, names: (string | null)[]) =>
    page.waitForFunction(text => document.body.dataset.names === text, JSON.stringify(names));
  await room(createRoomHost(game(4), files), async open => {
    const [a, b, c, d] = await Promise.all(Array.from({ length: 4 }, open));
    assert(a && b && c && d);
    await fits(a);
    await nameField(a).fill("Ana");
    await fits(a);
    const code = await create(a);
    const invited = "Send friends the link, or the code if they have the game open.";
    await says(a, `1 of 4 players is here. You are ${isolated("Ana")}, player 1. ${invited}`);
    await fits(a);
    await listen(a);
    await nameField(b).fill("<b>Bo</b>");
    await join(b, code);
    await says(
      b,
      `2 of 4 players are here. You are ${isolated("<b>Bo</b>")}, player 2. Play starts when everyone joins.`,
    );
    await nameField(c).fill("\u05d0\u05e0\u05d4 5");
    await join(c, code);
    await says(a, `3 of 4 players are here. You are ${isolated("Ana")}, player 1. ${invited}`);
    await join(d, code);
    const players = [a, b, c, d];
    const names = ["Ana", "<b>Bo</b>", "\u05d0\u05e0\u05d4 5", null];
    for (const page of players) {
      await roomButton(page).waitFor();
      // The names stay on each later snapshot.
      const tick = await page.evaluate(() => Number(document.body.dataset.tick));
      await page.waitForFunction(tick => Number(document.body.dataset.tick) > tick + 2, tick);
      await drawn(page, names);
    }
    await roomButton(b).click();
    await says(b, `4 of 4 players are here. You are ${isolated("<b>Bo</b>")}, player 2.`);
    await button(b, "Back to game").click();

    const resumes = "Play resumes when they return.";
    await d.context().setOffline(true);
    await says(a, `Player 4 lost connection. ${resumes}`);
    await c.context().setOffline(true);
    await says(a, `${isolated("\u05d0\u05e0\u05d4 5")} and player 4 lost connection. ${resumes}`);
    await b.context().setOffline(true);
    const three = `${isolated("<b>Bo</b>")}, ${isolated("\u05d0\u05e0\u05d4 5")} and player 4`;
    await says(a, `${three} lost connection. ${resumes}`);
    assert.equal(await status(a).locator("b").count(), 0);
    await fits(a);
    const texts = await heard(a);
    for (const [i, text] of texts.entries()) assert.notEqual(text, texts[i - 1]);
    for (const page of [b, c, d]) await page.context().setOffline(false);
    for (const page of players) await roomButton(page).waitFor();
    // A reload returns to the same seat and name.
    await b.reload();
    await roomButton(b).waitFor();
    for (const page of players) await drawn(page, names);

    // The field keeps the name for the next room. An empty field removes it.
    await roomButton(b).click();
    await button(b, "End match").click();
    await button(b, "End for everyone").click();
    await b.reload();
    assert.equal(await nameField(b).inputValue(), "<b>Bo</b>");
    await nameField(b).fill("");
    await b.reload();
    assert.equal(await nameField(b).inputValue(), "");
    // Another script can store a text that the host would refuse.
    await b.evaluate(() => localStorage.setItem("simwren.name:/", "x".repeat(200)));
    await b.reload();
    await create(b);
    await says(b, `1 of 4 players is here. You are ${isolated("x".repeat(20))}, player 1. ${invited}`);
  });
  await room(createRoomHost(game(8), files), async open => {
    const a = await open();
    // Without storage the name still counts for this visit.
    await a.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("Denied", "SecurityError");
        },
      });
    });
    await a.reload();
    await nameField(a).fill("Ana");
    const code = await create(a);
    const url = a.url().replace("http", "ws") + "play";
    const wide = "W".repeat(20);
    const guests = Array.from({ length: 7 }, () =>
      peer<number>(url, { type: "join", invite: code.replaceAll(" ", ""), name: wide }),
    );
    try {
      await roomButton(a).waitFor();
      for (const { socket } of guests) socket.terminate();
      const roster = lobby(a).locator("#roster");
      await roster.filter({ hasText: /^(.W{18}(WW| \d).(, | and )?){7} lost connection\.$/ }).waitFor();
      await fits(a);
    } finally {
      for (const { socket } of guests) socket.terminate();
    }
  });
  await room(createRoomHost(game(2), files), async open => {
    const a = await open();
    const b = await open();
    let code = await create(a);
    await says(a, "Send friends the link, or the code if they have the game open.");
    // With a name, a two-seat room also says who the player is.
    await button(a, "Close room").click();
    await button(a, "End for everyone").click();
    await nameField(a).fill("Ana");
    code = await create(a);
    await says(
      a,
      `You are ${isolated("Ana")}, player 1. Send friends the link, or the code if they have the game open.`,
    );
    await fits(a);
    await nameField(b).fill("Bo");
    await join(b, code);
    for (const page of [a, b]) await roomButton(page).waitFor();
    await a.context().setOffline(true);
    await says(b, `${isolated("Ana")} lost connection. Play resumes when they return.`);
    await a.context().setOffline(false);
    for (const page of [a, b]) await roomButton(page).waitFor();
    await b.context().setOffline(true);
    await says(a, `${isolated("Bo")} lost connection. Play resumes when they return.`);
  });
  assert.deepEqual(errors, []);
}

/** Both example games show the rival's name as text and stay inside a small phone. */
export async function gameNames(browser: Browser, tideCall: Host, seedDash: Host) {
  const long = "<i>WWWWWWWWWWWWWW</i>";
  const shown = long.slice(0, 20);
  for (const host of [tideCall, seedDash]) {
    const { server, sockets, rooms } = host;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const pages: Page[] = [];
    try {
      for (let i = 0; i < 2; i++) {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        pages.push(page);
        await page.goto(url);
      }
      const [a, b] = pages;
      assert(a && b);
      await a.locator("#name").fill("Ana");
      await b.locator("#name").evaluate((node, text) => {
        // The field limits typed text. The host must limit the rest.
        (node as HTMLInputElement).value = text;
      }, long);
      await a.getByRole("button", { name: "Create room" }).click();
      const code = await a.getByRole("textbox", { name: "Invite code" }).inputValue();
      await b.locator("#invite").fill(code);
      await b.getByRole("button", { name: "Join room" }).click();
      for (const page of pages) await roomButton(page).waitFor();
      const fits = async (page: Page) => {
        for (const [width, height] of [
          [320, 568],
          [390, 844],
        ] as const) {
          await page.setViewportSize({ width, height });
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
      };
      const text = (page: Page, id: string, value: string) =>
        page.waitForFunction(
          ([id, value]) => document.getElementById(id ?? "")?.textContent === value,
          [id, value],
        );
      if (host === tideCall) {
        for (const id of ["rival-name", "their-name"]) {
          await text(a, id, shown);
          await text(b, id, "Ana");
        }
        for (const page of pages) await page.locator("#hand button:enabled").first().click();
        await a.locator("#result").filter({ hasText: "Round 1" }).waitFor();
        await a
          .locator("#announcement")
          .filter({ hasText: `${shown} played` })
          .waitFor({ state: "attached" });
        await a.reload();
        await text(a, "rival-name", shown);
      } else {
        await text(a, "coral", "Ana (you) · 0");
        await text(a, "sky", `${shown} · 0`);
        await text(b, "coral", "Ana · 0");
      }
      for (const page of pages) await fits(page);
      assert.equal(await a.locator("main i:text('W')").count(), 0);
      // The next room must not start with the old name.
      for (const { roomId } of rooms.list()) rooms.close(roomId);
      await lobby(a).getByText("A player ended the match.").waitFor();
      if (host === tideCall) for (const id of ["rival-name", "their-name"]) await text(a, id, "Rival");
    } finally {
      await Promise.allSettled(pages.map(page => page.close()));
      await rooms.stop();
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.close();
    }
  }
}

/** Play through the lobby on a host with `partial: true`, and on the same host without it. */
export async function partialRooms(browser: Browser) {
  const page = `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width"><title>Partial</title>
    <script type="importmap">{"imports":{"simwren/client":"/simwren-client.js"}}</script>
    <script type="module">
      import { connect } from "simwren/client";
      import { createPredictor } from "/predict.js";
      const log = window.log = { events: [], order: [], frame: null, closed: 0, stats: null, shown: null };
      const predict = (view, _slot, input) => input ? { ...view, total: view.total + 1 } : view;
      const display = createPredictor({ tickMs: 50, predict });
      const room = connect(frame => {
        log.frame = frame;
        log.order.push({ draw: frame.tick, room: frame.state.room });
        display.receive(frame, performance.now());
        log.stats = display.stats(performance.now());
        log.shown = display.view(performance.now());
        // A test can hold a draw open until it calls release().
        return window.held;
      }, () => { log.closed++; log.order.push({ closed: true }); display.reset(); });
      window.hold = () => { window.held = new Promise(done => { window.release = () => { window.held = null; done(); }; }); };
      if (location.search !== "?silent") room.onCritical((tick, events) => {
        if (location.search === "?broken") throw new Error("Broken handler");
        log.events.push([tick, ...events]);
        log.order.push({ event: tick, text: events[0] });
      });
      window.mark = () => {
        const input = { mark: 1 };
        display.input(room.send(input), input, performance.now());
      };
    </script><body></body></html>`;
  type State = { room: number; tick: number; total: number; marks: { id: number; slot: number }[] };
  type Mark = { mark: 1 };
  let count = 0;
  // Each projection that the host made, so the page can prove that it rebuilt the same one.
  const views = new Map<string, unknown>();
  const project = (state: State, slot: number) => ({
    room: state.room,
    total: state.total,
    // The IDs repeat in each room and for each seat, so a wrong baseline gives a wrong secret.
    entities: state.marks.map(mark => ({ ...mark, secret: `${state.room}:${slot}` })),
  });
  const game: PrivateGame<State, Mark, ReturnType<typeof project>> = {
    slots: 2,
    tickMs: 50,
    initial: () => {
      count++;
      return {
        room: count,
        tick: 0,
        total: 0,
        marks: Array.from({ length: count }, (_, id) => ({ id, slot: 9 })),
      };
    },
    accepts: (value): value is Mark => JSON.stringify(value) === '{"mark":1}',
    step(state, inputs) {
      const marks = inputs.flatMap((input, slot) => (input ? [slot] : []));
      return {
        ...state,
        tick: state.tick + 1,
        total: state.total + marks.length,
        marks: [...state.marks, ...marks.map((slot, i) => ({ id: state.marks.length + i, slot }))],
      };
    },
    view(state, slot) {
      const view = project(state, slot);
      views.set(`${state.room}:${slot}:${state.tick}`, view);
      return { ...view, critical: [`private ${state.room}:${slot}:${state.tick}`] };
    },
  };
  const files = {
    "/": ["text/html", new TextEncoder().encode(page)] as [string, Uint8Array],
    "/predict.js": ["text/javascript", "dist/src/predict.js"] as [string, string],
    ...roomClientFiles(),
  };
  type Step = { draw?: number; room?: number; event?: number; text?: string; closed?: true };
  type Log = {
    events: [number, string][];
    order: Step[];
    frame: { state: ReturnType<typeof project>; slot: number; tick: number; names?: (string | null)[] };
    closed: number;
    stats: { pending: number };
    shown: { total: number };
  };
  const read = (page: Page) => page.evaluate(() => (window as unknown as { log: Log }).log);
  const waitForTick = (page: Page, tick: number) =>
    page.waitForFunction(tick => (window as unknown as { log: Log }).log.frame?.tick > tick, tick);
  /** Compare the latest frame of a page with the projection that the host made for that seat and tick. */
  async function exact(page: Page, slot: number) {
    const { frame } = await read(page);
    assert.equal(frame.slot, slot);
    assert.deepEqual(frame.state, views.get(`${frame.state.room}:${slot}:${frame.tick}`));
    return frame;
  }
  /**
   * Each event of the current room belongs to this seat and arrives once, in order and without a gap. Every
   * draw comes after the event of its own tick. Return the first event. Only a reload can miss earlier ones.
   */
  async function ordered(page: Page, slot: number) {
    const { order, frame } = await read(page);
    const { room } = frame.state;
    let first: number | undefined;
    let last: number | undefined;
    let drawn: number | undefined;
    for (const step of order) {
      if (step.draw !== undefined && step.room === room) {
        if (last !== undefined) assert(step.draw <= last, `tick ${step.draw} drew before its event`);
        drawn = step.draw;
      } else if (step.event !== undefined && step.text?.startsWith(`private ${room}:`)) {
        assert.equal(step.text, `private ${room}:${slot}:${step.event}`);
        // The first view after a reload can show a tick whose event the old page has handled.
        const before = last ?? drawn;
        if (before !== undefined) assert.equal(step.event, before + 1);
        first ??= step.event;
        last = step.event;
      }
    }
    assert(last !== undefined && drawn !== undefined && last >= drawn);
    return first;
  }
  for (const partial of [true, false]) {
    const { server, sockets, rooms } = createRoomHost(game, files, partial ? { partial } : {});
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const pages: Page[] = [];
    async function open(query = "") {
      const page = await browser.newPage();
      pages.push(page);
      page.setDefaultTimeout(20_000);
      const seen = { types: [] as string[], errors: [] as string[], warnings: [] as string[] };
      page.on("pageerror", error => seen.errors.push(error.message));
      page.on("console", message => {
        if (message.type() === "warning") seen.warnings.push(message.text());
      });
      page.on("websocket", socket =>
        socket.on("framereceived", ({ payload }) => seen.types.push(JSON.parse(String(payload)).type)),
      );
      await page.goto(url + query);
      return { page, seen };
    }
    async function pair(host: Page, guest: Page) {
      await host.getByRole("button", { name: "Create room" }).click();
      const code = await host.getByRole("textbox", { name: "Invite code" }).inputValue();
      await guest.locator("#invite").fill(code);
      await guest.getByRole("button", { name: "Join room" }).click();
      for (const page of [host, guest]) await roomButton(page).waitFor();
    }
    const mark = (page: Page) => page.evaluate(() => (window as unknown as { mark: () => void }).mark());
    const drawn = (page: Page, total: number) =>
      page.waitForFunction(total => {
        const { frame, stats, shown } = (window as unknown as { log: Log }).log;
        return frame?.state.total === total && stats.pending === 0 && shown.total === total;
      }, total);
    try {
      const [a, b] = [await open(), await open()];
      await a.page.locator("#name").fill("Ana");
      await pair(a.page, b.page);
      await mark(a.page);
      for (const { page } of [a, b]) await drawn(page, 1);
      if (!partial) {
        // A full host keeps `critical` in the view and never calls the handler.
        const { events, frame } = await read(b.page);
        assert.deepEqual(events, []);
        assert.match(JSON.stringify(frame.state), /"critical":\["private /);
        assert(a.seen.types.includes("snapshot") && !a.seen.types.includes("partial"));
        assert.deepEqual([...a.seen.errors, ...a.seen.warnings], []);
        continue;
      }
      assert(a.seen.types.includes("partial") && !a.seen.types.includes("snapshot"));
      for (const [slot, { page }] of [a, b].entries()) {
        await exact(page, slot);
        assert.equal(await ordered(page, slot), 1);
      }

      // The guest loses the network. The room pauses, and the same page then continues without a gap.
      await b.page.context().setOffline(true);
      await lobby(b.page).getByText("Offline").waitFor();
      await lobby(a.page).getByText("Match paused").waitFor();
      await b.page.context().setOffline(false);
      for (const { page } of [a, b]) await roomButton(page).waitFor();
      await mark(b.page);
      for (const { page } of [a, b]) await drawn(page, 2);
      for (const [slot, { page }] of [a, b].entries()) {
        const { tick, names } = await exact(page, slot);
        assert.deepEqual(names, ["Ana", null]);
        await waitForTick(page, tick + 3);
        assert.equal(await ordered(page, slot), 1);
      }

      // A reload starts with an empty decoder and still gets the whole view.
      await b.page.reload();
      for (const { page } of [a, b]) await roomButton(page).waitFor();
      await mark(b.page);
      for (const { page } of [a, b]) await drawn(page, 3);
      assert.deepEqual((await exact(b.page, 1)).names, ["Ana", null]);
      await ordered(b.page, 1);

      // The same tabs play a new room in swapped seats. Tick 1 comes again, so an old decoder would drop it.
      await roomButton(a.page).click();
      await a.page.getByRole("button", { name: "End match" }).click();
      await a.page.getByRole("button", { name: "End for everyone" }).click();
      for (const { page } of [a, b]) await lobby(page).getByText("A player ended the match.").waitFor();
      const old = (await read(a.page)).frame.state.room;
      await pair(b.page, a.page);
      await mark(a.page);
      for (const [slot, { page }] of [b, a].entries()) {
        await drawn(page, 1);
        const { state } = await exact(page, slot);
        assert(state.room > old);
        assert.equal(await ordered(page, slot), 1);
      }
      assert.deepEqual([...a.seen.errors, ...a.seen.warnings, ...b.seen.errors, ...b.seen.warnings], []);

      // Without a handler, the console gets one warning with the tick and without the private event.
      const [silent, broken] = [await open("?silent"), await open("?broken")];
      await silent.page.getByRole("button", { name: "Create room" }).click();
      const code = await silent.page.getByRole("textbox", { name: "Invite code" }).inputValue();
      await broken.page.locator("#invite").fill(code);
      await broken.page.getByRole("button", { name: "Join room" }).click();
      // An error in the handler reaches the console before the lobby closes that connection.
      await lobby(broken.page).getByText("This match could not run.").waitFor();
      assert.deepEqual(broken.seen.errors, ["Broken handler"]);
      await lobby(silent.page).getByText("Match paused").waitFor();
      assert.deepEqual(silent.seen.warnings, [
        "No handler for the critical events of tick 1. Call onCritical() after connect().",
      ]);
    } finally {
      await Promise.allSettled(pages.map(page => page.close()));
      await rooms.stop();
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.close();
    }
  }

  // An open roster plays with one player, so a new seat gets events at once.
  const { server, sockets, rooms } = createRoomHost(game, files, {
    partial: true,
    roster: state => state,
    reconnectMs: 500,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const pages: Page[] = [];
  async function open() {
    const page = await browser.newPage();
    pages.push(page);
    page.setDefaultTimeout(20_000);
    await page.goto(url);
    return page;
  }
  try {
    const a = await open();
    await a.getByRole("button", { name: "Create room" }).click();
    await roomButton(a).waitFor();
    await waitForTick(a, 5);
    assert.equal(await ordered(a, 0), 1);
    await roomButton(a).click();
    const code = await a.getByRole("textbox", { name: "Invite code" }).inputValue();
    // A late guest, and then another player who takes over that seat, see only their own time in it.
    let past = 5;
    for (let i = 0; i < 2; i++) {
      const guest = await open();
      const wait = Date.now() + 20_000;
      while (!(await roomButton(guest).isVisible())) {
        assert(Date.now() < wait, "The seat did not become free");
        await guest.locator("#invite").fill(code);
        await guest.getByRole("button", { name: "Join room" }).click();
        await roomButton(guest)
          .or(guest.getByText(/no longer active/))
          .first()
          .waitFor();
      }
      const { tick } = await exact(guest, 1);
      await waitForTick(guest, tick + 5);
      const first = await ordered(guest, 1);
      assert(first !== undefined && first > past, `event ${first} is from before tick ${past}`);
      past = (await read(guest)).frame.tick;
      await guest.close();
    }

    // The network fails during a slow draw, and the player starts another room before that draw ends.
    // The game must clean up the old seat before it gets an event of the new one.
    await a.evaluate(() => (window as unknown as { hold: () => void }).hold());
    const { order } = await read(a);
    await a.waitForFunction(
      length => (window as unknown as { log: Log }).log.order.length > length + 3,
      order.length,
    );
    await a.context().setOffline(true);
    await a.getByRole("button", { name: "Return to lobby" }).click();
    await a.context().setOffline(false);
    await a.getByRole("button", { name: "Create room" }).click();
    // Without the right order, the events of the new room arrive in this time.
    await a.waitForTimeout(1000);
    assert.equal((await read(a)).closed, 0);
    await a.evaluate(() => (window as unknown as { release: () => void }).release());
    const old = order.findLast(step => step.room)?.room ?? 0;
    await a.waitForFunction(old => (window as unknown as { log: Log }).log.frame.state.room > old, old);
    await waitForTick(a, 3);
    const after = (await read(a)).order;
    const cleanup = after.findIndex(step => step.closed);
    const fresh = after.findIndex(step => step.text && !step.text.startsWith(`private ${old}:`));
    assert(cleanup >= 0 && cleanup < fresh, `The cleanup is step ${cleanup}, the first new event ${fresh}`);
    assert.equal(await ordered(a, 0), 1);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    await rooms.stop();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}
