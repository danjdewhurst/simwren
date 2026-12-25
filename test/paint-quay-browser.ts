import assert from "node:assert/strict";
import { once } from "node:events";
import type { BrowserContextOptions, Page } from "playwright-core";
import { bots } from "../examples/paint-quay/bot.ts";
import {
  bare,
  columns,
  game,
  initial,
  resultTicks,
  rows,
  type State,
  tally,
} from "../examples/paint-quay/game.ts";
import { createPaintQuayRooms } from "../examples/paint-quay/serve.ts";
import { launchChrome } from "./chrome.ts";
import { peer } from "./room-peer.ts";

// Set SIMWREN_SHOTS to a directory to save screenshots.
const shots = process.env.SIMWREN_SHOTS;
// These switches change the pace between steps, so the test waits for states and never for a full round.
let autopilot = false;
let hurry = false;
let hold = false;
/** The tiles of each slot, to set the scores of a round. */
let paint: number[] | undefined;
const rules: typeof game = {
  ...game,
  initial: () => initial(7),
  step(state, inputs) {
    const { random: _random, ...view } = state;
    const moves = autopilot ? bots.map(bot => bot(view)) : inputs;
    const short = { ...state, clock: Math.min(state.clock, 1), rest: Math.min(state.rest, 1) };
    const now = hurry && !(hold && state.rest) ? short : state;
    const owners = paint?.map((tiles, slot) => String(slot).repeat(tiles)).join("");
    const next = game.step(
      owners && !now.rest ? { ...now, owners: owners.padEnd(columns * rows, bare) } : now,
      moves,
    );
    return hold && next.rest ? { ...next, rest: resultTicks } : next;
  },
};
const reconnectMs = 6000;
const { server, sockets, rooms } = createPaintQuayRooms({ reconnectMs }, rules);
const browser = await launchChrome();
const errors: string[] = [];
let state: State | undefined;
const current = () => state as State;

async function until(ready: () => boolean | Promise<boolean>, reason: string) {
  const limit = Date.now() + 20_000;
  while (!(await ready())) {
    assert(Date.now() < limit, reason);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
async function open(url: string, options: BrowserContextOptions) {
  const page = await (await browser.newContext(options)).newPage();
  // Each picture copies the quay layer once, so this counts the pictures.
  await page.addInitScript(() => {
    const { prototype } = CanvasRenderingContext2D;
    const original = prototype.drawImage;
    Object.assign(window, { pictures: 0 });
    prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      (window as unknown as { pictures: number }).pictures++;
      return Reflect.apply(original, this, args);
    } as typeof original;
  });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  return page;
}
const status = (page: Page, text: string | RegExp) =>
  page.locator("#status").filter({ hasText: text }).waitFor();
/** Count the pictures that a page draws during 40 animation frames. */
const pictures = (page: Page) =>
  page.evaluate(async () => {
    const counter = window as unknown as { pictures: number };
    const before = counter.pictures;
    for (let frame = 0; frame < 40; frame++) await new Promise(requestAnimationFrame);
    return counter.pictures - before;
  });
const options = (page: Page) => page.getByRole("button", { name: "Room options" });
const score = (slot: number) => tally(current().owners)[slot] ?? 0;
async function join(page: Page, invite: string) {
  await page.locator("#invite").fill(invite);
  await page.getByRole("button", { name: "Join room" }).click();
  await options(page).waitFor();
}

/** Every part must fit the window, and the room button must cover none of them. */
async function checkLayout(page: Page, [width, height]: [number, number]) {
  await page.setViewportSize({ width, height });
  const faults = await page.evaluate(() => {
    const parts = [
      ...document.querySelectorAll<HTMLElement>("#clock, #help, #scores li, #quay, #status, nav button"),
    ]
      .filter(part => part.checkVisibility())
      .map(part => ({
        name: part.id || part.textContent || part.tagName,
        box: part.getBoundingClientRect(),
      }));
    const room = [...document.body.children]
      .map(child => child.shadowRoot?.querySelector("#options"))
      .find(Boolean) as HTMLElement;
    parts.push({ name: "room button", box: room.getBoundingClientRect() });
    return parts.flatMap(({ name, box }, i) => [
      ...(box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight
        ? [`${name} is outside`]
        : []),
      ...parts
        .slice(i + 1)
        .filter(
          ({ box: other }) =>
            box.left < other.right &&
            other.left < box.right &&
            box.top < other.bottom &&
            other.top < box.bottom,
        )
        .map(other => `${name} overlaps ${other.name}`),
    ]);
  });
  assert.deepEqual(faults, [], `${width}x${height}`);
}
const save = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/paint-quay-${name}.png` });
};

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  const phone = {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  };
  const desk = await open("about:blank", { viewport: { width: 1280, height: 800 } });
  desk.on("websocket", socket =>
    socket.on("framereceived", ({ payload }) => {
      const frame = JSON.parse(String(payload));
      if (frame.type === "snapshot") state = frame.state;
    }),
  );
  await desk.goto(url);

  // One painter practises at once and the clock waits.
  await desk.getByRole("button", { name: "Create room" }).click();
  await status(desk, /alone, so the clock waits\. Open Room/);
  await options(desk).click();
  const invite = await desk.getByRole("textbox", { name: "Invite code" }).inputValue();
  await desk.keyboard.press("ArrowRight");
  await desk.getByRole("button", { name: "Back to game" }).click();
  assert.equal(score(0), 0, "The open dialog must keep the arrow key");
  await desk.keyboard.press("ArrowRight");
  await until(() => score(0) === 1, "A short key press did not paint one tile");
  assert.deepEqual([current().clock, current().players[0]], [600, { x: 4, y: 3, active: true }]);
  await desk.getByRole("button", { name: "How to play" }).click();
  await desk.getByRole("button", { name: "Back to the quay" }).click();
  await desk.keyboard.down("KeyD");
  await desk.keyboard.down("KeyS");
  await until(() => (current().players[0]?.y ?? 0) > 3, "The newer key did not win");
  await desk.keyboard.up("KeyS");
  await desk.keyboard.up("KeyD");
  await desk
    .locator("#where")
    .filter({ hasText: /You are Red at column \d+, row \d+\. The nearest/ })
    .waitFor();

  // A friend starts a new round, so the practice paint goes.
  const second = await open(url, phone);
  await join(second, invite);
  await until(() => current().clock < 600 && score(0) === 0, "The round did not start with an empty quay");
  await second.getByRole("button", { name: "Left" }).tap();
  await until(() => score(1) === 1, "A tap did not paint one tile");

  // The third painter uses the left stick of a gamepad and asks for reduced motion.
  const third = await open(url, { ...phone, reducedMotion: "reduce" });
  await join(third, invite);
  await until(() => current().players[2]?.active === true, "The third painter did not join");
  const push = (axes: number[]) =>
    third.evaluate(axes => {
      const pad = { connected: true, mapping: "standard", index: 0, id: "test", axes, buttons: [] };
      navigator.getGamepads = () => [pad] as unknown as Gamepad[];
    }, axes);
  await third.bringToFront();
  await push([0, 0]);
  await until(async () => {
    // The stick must rest at its centre before it counts.
    await push([0, 0]);
    await new Promise(resolve => setTimeout(resolve, 250));
    await push([-0.4, 0.9]);
    await new Promise(resolve => setTimeout(resolve, 250));
    return (current().players[2]?.y ?? 0) > 3;
  }, "The stick did not move the painter down");
  await push([0, 0]);

  // Without motion, a picture changes only with the state, the window or the motion setting.
  await until(async () => (await pictures(third)) === 0, "The still picture did not stop");
  const quiet = current().clock;
  assert.equal(await pictures(third), 0);
  assert(current().clock < quiet, "The clock must run while the picture stays still");
  assert((await pictures(desk)) >= 39, "The moving picture must follow each frame");
  const drawn = () => third.evaluate(() => (window as unknown as { pictures: number }).pictures);
  const start = await drawn();
  await second.getByRole("button", { name: "Up" }).tap();
  await until(async () => (await drawn()) > start, "The still picture did not show a step");
  await until(async () => (await pictures(third)) === 0, "The still picture kept moving after a step");
  // A step gives a few pictures and no glide. The drops would add about 25 more.
  assert((await drawn()) - start <= 4, "A step must not start an animation");
  const small = await drawn();
  await third.setViewportSize({ width: 360, height: 640 });
  await until(async () => (await drawn()) > small, "A new size left the picture empty");
  await third.setViewportSize(phone.viewport);
  await third.emulateMedia({ reducedMotion: "no-preference" });
  await until(async () => (await pictures(third)) >= 39, "The motion setting did not start the motion");
  await third.emulateMedia({ reducedMotion: "reduce" });
  await until(async () => (await pictures(third)) === 0, "The motion setting did not stop the motion");

  // A late player takes the next seat in the same round. A reload keeps a seat and its paint.
  const round = current().round;
  const late = await open(url, { ...phone, viewport: { width: 844, height: 390 } });
  await join(late, invite);
  await until(() => current().players[3]?.active === true, "The late player did not join");
  assert.equal(current().round, round);
  await late.getByRole("button", { name: "Up" }).tap();
  await until(() => score(3) === 1, "The late player did not paint");
  const kept = score(1);
  await second.reload();
  await options(second).waitFor();
  await until(() => current().players[1]?.active === true, "The reload lost the seat");
  assert.equal(score(1), kept);
  await second.locator("#scores .you").getByRole("img", { name: "Painter 2, Blue" }).waitFor();

  autopilot = true;
  await until(() => current().owners.replaceAll(".", "").length > 170, "The bots did not paint the quay");
  await desk.bringToFront();
  await save(desk, "desktop");
  await second.bringToFront();
  await save(second, "phone");
  await late.bringToFront();
  await save(late, "landscape");
  autopilot = false;

  // The paint of a painter who drops stays until a new player takes the seat.
  await late.context().close();
  await desk.getByText("Green (away)").waitFor();
  assert(score(3) > 0);
  const tooSoon = rooms.list()[0]?.connected;
  assert.deepEqual(tooSoon?.slice(0, 4), [true, true, true, false]);
  await new Promise(resolve => setTimeout(resolve, reconnectMs + 500));
  const fresh = await open(url, { ...phone, viewport: { width: 844, height: 390 } });
  await join(fresh, invite);
  await until(() => current().players[3]?.active === true, "The replacement did not get the free seat");
  assert.equal(score(3), 0);
  assert(score(0) > 0, "The replacement must not reset the others");

  // Four more seats fill the room, and the ninth player stays out.
  const endpoint = `ws://127.0.0.1:${address.port}/play`;
  const code = invite.replaceAll(" ", "");
  const extras = [4, 5, 6, 7].map(() => peer(endpoint, { type: "join", invite: code }));
  await until(() => current().players.every(player => player.active), "The room did not fill");
  assert.equal(await peer(endpoint, { type: "join", invite: code }).closed, 4001);
  assert.equal(await desk.locator("#scores li:visible").count(), 8);
  for (const size of [
    [390, 844],
    [360, 640],
    [844, 390],
    [667, 375],
    [768, 1024],
  ] as [number, number][])
    await checkLayout(second, size);
  await second.setViewportSize(phone.viewport);
  for (const size of [
    [1024, 640],
    [1920, 1080],
    [1280, 800],
  ] as [number, number][])
    await checkLayout(desk, size);
  autopilot = true;
  await until(() => tally(current().owners).every(tiles => tiles > 3), "A painter did not paint");
  autopilot = false;
  await save(second, "phone-eight");

  hold = hurry = true;
  const pages = [desk, second, third, fresh];
  for (const [i, page] of pages.entries()) {
    await status(page, /^Round 1 is over\./);
    await page.bringToFront();
    await page.locator("#result h2").filter({ hasText: /win/ }).waitFor();
    assert.equal(await page.locator("#table li").count(), 8);
    const inside = await page.evaluate(() => {
      const box = document.querySelector("#result")?.getBoundingClientRect();
      const board = document.querySelector("#board")?.getBoundingClientRect();
      return !!box && !!board && box.top >= board.top && box.bottom <= board.bottom;
    });
    assert(inside, "The result must fit on the quay");
    await save(page, `result-${i}`);
  }
  hold = hurry = false;
  // One guest leaves. The match goes on, and the seat is free at once.
  await options(fresh).click();
  assert.equal(await fresh.getByRole("button", { name: "End match" }).count(), 0);
  await fresh.getByRole("button", { name: "Leave room" }).tap();
  await fresh.getByText("The others keep playing.").waitFor();
  await fresh.getByRole("button", { name: "Leave room" }).tap();
  await status(fresh, /^You left the quay/);
  await fresh.getByText("You left the room.").waitFor();
  await until(() => current().players[3]?.active === false, "The guest did not leave");
  await join(fresh, invite);
  await until(() => current().players[3]?.active === true, "The free seat did not admit a player");
  // The creator removes the last player in a full list, which scrolls on a small phone.
  await options(desk).click();
  await desk.getByRole("button", { name: "Players", exact: true }).click();
  assert.equal(await desk.getByRole("button", { name: /^Remove / }).count(), 7);
  await desk.setViewportSize({ width: 320, height: 568 });
  await save(desk, "players-small");
  assert(
    await desk
      .locator("dialog[aria-labelledby=title]")
      .evaluate(node => node.scrollWidth <= node.clientWidth),
    "The list of players is too wide",
  );
  await desk.getByRole("button", { name: "Remove Player 8" }).click();
  await desk.getByRole("button", { name: "Remove player", exact: true }).click();
  assert.equal(await extras[3]?.closed, 4014);
  await desk.getByText("The old invite no longer works.").waitFor();
  await until(() => current().players[7]?.active === false, "The player was not removed");
  await desk.setViewportSize({ width: 1280, height: 800 });
  await desk.getByRole("button", { name: "Back", exact: true }).click();
  assert.notEqual(await desk.getByRole("textbox", { name: "Invite code" }).inputValue(), invite);
  await desk.getByRole("button", { name: "Back to game" }).click();
  for (const { socket } of extras) socket.close();
  await until(() => current().round === 2 && current().rest === 0, "The next round did not start");
  for (const page of pages) await page.locator("#result").waitFor({ state: "hidden" });

  await options(desk).click();
  await desk.getByRole("button", { name: "End match" }).click();
  await desk.getByRole("button", { name: "End for everyone" }).click();
  for (const page of pages) await status(page, /^You left the quay/);
  // The same page can host another room.
  await desk.getByRole("button", { name: "Create room" }).click();
  await status(desk, /You are alone/);
  await until(() => current().round === 1 && score(0) === 0, "The next room kept the old quay");

  // The rival leaves in the lead. The round still ends, and a new player in that seat gets no win.
  await options(desk).click();
  const other = await desk.getByRole("textbox", { name: "Invite code" }).inputValue();
  await desk.getByRole("button", { name: "Back to game" }).click();
  const rival = await open(url, phone);
  await join(rival, other);
  await rival.getByRole("button", { name: "Left" }).tap();
  await until(() => score(1) === 1, "The rival did not paint");
  await rival.context().close();
  await status(desk, /You are alone, but this round still ends/);
  hold = hurry = true;
  const heading = (page: Page) =>
    page
      .locator("#winner")
      .filter({ hasText: /^Blue wins!$/ })
      .waitFor();
  await heading(desk);
  await new Promise(resolve => setTimeout(resolve, reconnectMs + 500));
  const heir = await open(url, phone);
  await join(heir, other);
  await status(heir, "Round 1 is over. Blue wins! You play as Blue in the next round.");
  await heading(heir);
  assert.equal(await heir.locator("#table .you, #scores .you").count(), 0);
  await heading(desk);
  for (const page of [desk, heir])
    assert.deepEqual(await page.locator("#table b").allTextContents(), ["1", "0"]);
  hold = hurry = false;
  await until(() => current().round === 2 && current().rest === 0, "The heir did not get a new round");
  await heir.locator("#scores .you").getByText("You").waitFor();

  // A bot paints from the next free seat until the first painter removes it.
  await options(desk).click();
  await desk.getByRole("button", { name: "Players" }).click();
  await desk.getByRole("button", { name: "Add a bot" }).click();
  await until(() => score(2) > 2, "The bot did not paint");
  await desk.getByRole("button", { name: "Remove \u2068Bot\u2069" }).click();
  await until(() => current().players[2]?.active === false, "The bot did not leave");

  // Names replace the paint names of the rivals. The one from right to left must not reorder a sentence.
  const long = "W".repeat(20);
  const ana = await open(url, phone);
  await ana.getByRole("textbox", { name: "Your name (optional)" }).fill(`${"W".repeat(19)}0`);
  await ana.getByRole("button", { name: "Create room" }).click();
  await options(ana).click();
  const party = await ana.getByRole("textbox", { name: "Invite code" }).inputValue();
  await ana.getByRole("button", { name: "Back to game" }).click();
  const guest = async (slot: number, name?: string) => {
    const joined = peer<State>(endpoint, { type: "join", invite: party.replaceAll(" ", ""), name });
    await joined.until(() => true, 20_000);
    assert.equal(joined.seat.slot, slot);
    return joined;
  };
  const texts = (list: string) => ana.locator(`${list} li:not([hidden]) .name`).allTextContents();
  const shows = async (list: string, expected: string[]) => {
    await until(
      async () => (await texts(list)).join() === expected.join(),
      `${list} must show ${expected.join()}`,
    );
  };
  await shows("#scores", ["You"]);
  const guests = [await guest(1, "דנה"), await guest(2), await guest(3, long)];
  await shows("#scores", ["You", "דנה", "Yellow", long]);
  await status(ana, "Round 1. You are Red. Paint!");
  assert.equal(await ana.locator("#scores .name").nth(1).getAttribute("dir"), "auto");

  /** Every line must hold its content, and only a rival name can end in an ellipsis. */
  const checkNames = async ([width, height]: [number, number], named: number) => {
    await checkLayout(ana, [width, height]);
    const found = await ana.evaluate(() => {
      const fits = (node: Element) => node.scrollWidth <= node.clientWidth;
      const all = (selector: string) =>
        [...document.querySelectorAll<HTMLElement>(selector)].filter(node => node.checkVisibility());
      const board = document.querySelector("#board")?.getBoundingClientRect();
      return {
        page: document.documentElement.scrollWidth <= innerWidth,
        wide: all("#scores li, #scores .you .name, #status, #result, #winner, #table, #table li")
          .filter(node => !fits(node))
          .map(node => node.id || node.textContent),
        inside: all("#result").every(node => {
          const box = node.getBoundingClientRect();
          return !!board && box.top >= board.top && box.bottom <= board.bottom;
        }),
        named: all("#scores .name").length,
      };
    });
    const size = `${width}x${height} with ${named} names`;
    assert.deepEqual(found, { page: true, wide: [], inside: true, named }, size);
  };
  const upright: [number, number][] = [
    [390, 844],
    [360, 640],
    [768, 1024],
  ];
  const wide: [number, number][] = [
    [844, 390],
    [1280, 720],
  ];
  // Up to four lines leave space for the names of the rivals. A line stays while its paint does.
  for (const count of [2, 3, 4, 5, 8]) {
    if (count === 2)
      for (const { socket } of guests.splice(1)) socket.send(JSON.stringify({ type: "leave" }));
    if (count === 3) guests.push(await guest(2));
    if (count === 4) guests.push(await guest(3, long));
    paint = [152, 100, ...Array<number>(count - 2).fill(2)];
    await ana
      .locator("#scores li:not([hidden])")
      .nth(count - 1)
      .waitFor();
    await until(
      async () => (await ana.locator("#scores li:not([hidden])").count()) === count,
      `${count} lines`,
    );
    await ana.locator("#scores .you").getByText("152").waitFor();
    for (const size of upright) await checkNames(size, count > 4 ? 1 : count);
    for (const size of wide) await checkNames(size, size[0] < 900 ? 0 : count);
  }
  const cut = (selector: string) =>
    ana
      .locator(selector)
      .filter({ hasText: long })
      .evaluate(node => node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow);
  await ana.setViewportSize(phone.viewport);
  paint = [70, 100, 5, 100];
  await shows("#scores", ["You", "דנה", "Yellow", long]);
  assert.equal(await cut("#scores .name"), "ellipsis");

  // The result uses the names too.
  hold = hurry = true;
  const winner = (text: string) =>
    until(
      async () => (await ana.locator("#winner").textContent()) === text,
      `The winner line must be ${text}`,
    );
  await winner(`\u2068דנה\u2069 and \u2068${long}\u2069 share the win!`);
  await shows("#table", ["דנה", long, "You", "Yellow"]);
  assert.equal(await cut("#table .name"), "ellipsis");
  for (const size of upright) await checkNames(size, 4);
  for (const size of wide) await checkNames(size, size[0] < 900 ? 0 : 4);
  await ana.setViewportSize(phone.viewport);
  const row = await ana.locator("#table li").first().elementHandle();
  const { tick } = guests[0]?.frame ?? { tick: 0 };
  await guests[0]?.until(frame => frame.tick > tick + 3, 20_000);
  assert(await row?.evaluate(node => node.isConnected), "A snapshot must not rebuild the same result");

  // A player who leaves takes the name along. The next one in that seat must not get the old line.
  guests[2]?.socket.send(JSON.stringify({ type: "leave" }));
  await winner("\u2068דנה\u2069 and Green share the win!");
  await shows("#table", ["דנה", "Green", "You", "Yellow"]);
  guests[2] = await guest(3, "Cleo");
  await guests[2].until(({ state }) => state.result.some(line => line.gone), 20_000);
  await shows("#scores", ["You", "דנה", "Yellow", "Green"]);
  await ana.reload();
  await winner("\u2068דנה\u2069 and Green share the win!");
  await shows("#table", ["דנה", "Green", "You", "Yellow"]);
  await status(ana, "Round 1 is over. \u2068דנה\u2069 and Green share the win!");
  hold = hurry = false;
  paint = undefined;
  await shows("#scores", ["You", "דנה", "Yellow", "Cleo"]);

  // Eight long names share the win. The table lists them, and the text gives only their number.
  for (const { socket } of guests.splice(0)) socket.send(JSON.stringify({ type: "leave" }));
  await shows("#scores", ["You"]);
  const crowd = Array.from({ length: 7 }, (_, i) => `${"W".repeat(19)}${i + 1}`);
  for (const [i, name] of crowd.entries()) guests.push(await guest(i + 1, name));
  paint = Array<number>(8).fill(35);
  hold = hurry = true;
  await winner("8 players share the win!");
  await status(ana, /^Round \d+ is over\. 8 players share the win!$/);
  await shows("#table", ["You", ...crowd]);
  for (const size of upright) await checkNames(size, 1);
  for (const size of wide) await checkNames(size, size[0] < 900 ? 0 : 8);
  // Two long names stay in the text.
  paint = [20, 60, 60, 20, 20, 20, 20, 20];
  hold = false;
  const pair = `\u2068${crowd[0]}\u2069 and \u2068${crowd[1]}\u2069 share the win!`;
  await winner(pair);
  hold = true;
  await status(ana, pair);
  for (const size of upright) await checkNames(size, 1);
  for (const size of wide) await checkNames(size, size[0] < 900 ? 0 : 8);
  hold = hurry = false;
  paint = undefined;
  for (const { socket } of guests) socket.close();
  assert.deepEqual(errors, []);
  console.log("Paint the Quay browser check passed");
} finally {
  await browser.close();
  await rooms.stop();
  for (const socket of sockets.clients) socket.terminate();
  server.close();
}
