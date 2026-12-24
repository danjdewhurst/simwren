import assert from "node:assert/strict";
import { once } from "node:events";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import type { Browser, Page } from "playwright-core";
import type { createRoomHost } from "../src/server/host.ts";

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
      page.setDefaultTimeout(8000);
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
    copy.setDefaultTimeout(8000);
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
