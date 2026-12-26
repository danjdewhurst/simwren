import assert from "node:assert/strict";
import { once } from "node:events";
import type { BrowserContextOptions, CDPSession, Page } from "playwright-core";
import { game, initial, type State } from "../examples/foggy-pane/game.ts";
import { decode, encode, grid, maxStrokes, type Point, pointsIn } from "../examples/foggy-pane/ink.ts";
import { createFoggyPaneRooms } from "../examples/foggy-pane/serve.ts";
import { launchChrome } from "./chrome.ts";
import { peer } from "./room-peer.ts";

// Set SIMWREN_SHOTS to a directory to save screenshots.
const shots = process.env.SIMWREN_SHOTS;
const deck = ["lighthouse", "hot dog", "sailboat", "kite", "igloo", "swan", "robot", "tent"];
// The clock stops, so the test waits for states and never for a time. `hurry` ends the current part.
let hurry = false;
/** The room ignores this many commands of the drawer, as when two arrive in one tick. */
let lose = 0;
let lost = 0;
/** Give the pane this many dots, which is slow to do by hand. */
let dots = 0;
let state: State = initial(deck);
const rules: typeof game = {
  ...game,
  initial: () => initial(deck),
  step(before, inputs) {
    const kept = inputs.map((input, slot) => {
      if (slot !== before.drawer || !input || lost >= lose) return input;
      lost++;
      return null;
    });
    const next = game.step(hurry && before.clock > 1 ? { ...before, clock: 1 } : before, kept);
    if (next.phase !== before.phase) hurry = false;
    if (dots) {
      const points = encode([{ x: 9, y: 9 }]);
      next.strokes = Array.from({ length: dots }, (_, i) => ({
        id: i + 1,
        wide: false,
        more: false,
        points,
      }));
      dots = 0;
    }
    state =
      next.phase === before.phase && next.turn === before.turn ? { ...next, clock: before.clock } : next;
    return state;
  },
};
const { server, sockets, rooms } = createFoggyPaneRooms({}, rules);
const browser = await launchChrome();
const errors: string[] = [];

async function until(ready: () => boolean | Promise<boolean>, reason: string) {
  const limit = Date.now() + 30_000;
  while (!(await ready())) {
    assert(Date.now() < limit, reason);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
const phone: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 2,
};
async function open(url: string, options: BrowserContextOptions, name?: string) {
  const page = await (await browser.newContext(options)).newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  if (name) await page.locator("#name").fill(name);
  return page;
}
const options = (page: Page) => page.getByRole("button", { name: "Room options" });
const says = (page: Page, text: string | RegExp) =>
  page.locator("#status").filter({ hasText: text }).waitFor();
async function join(page: Page, invite: string) {
  await page.locator("#invite").fill(invite);
  await page.getByRole("button", { name: "Join room" }).click();
  await options(page).waitFor();
}
const sizes = {
  phone: { width: 390, height: 844 },
  landscape: { width: 844, height: 390 },
  desktop: { width: 1280, height: 720 },
};

/** Every part must fit the window, and the room button must cover none of them. */
async function checkLayout(page: Page) {
  const size = page.viewportSize();
  assert(size);
  // A phone zooms out when the page is too wide, so compare with the size of the screen.
  return page.evaluate(({ width, height }) => {
    const selector = "#clock, #help, #word, #board, #controls, #status, .player, #log";
    const parts = [...document.querySelectorAll<HTMLElement>(selector)]
      .filter(part => part.checkVisibility() && part.clientWidth > 0)
      .map(part => ({ name: part.id || part.textContent, box: part.getBoundingClientRect(), part }));
    const room = [...document.body.children]
      .map(child => child.shadowRoot?.querySelector<HTMLElement>("#options"))
      .find(Boolean);
    if (room) parts.push({ name: "room button", box: room.getBoundingClientRect(), part: room });
    return parts.flatMap(({ name, box, part }, i) => [
      ...(box.left < 0 || box.top < 0 || box.right > width || box.bottom > height
        ? [`${name} is outside`]
        : []),
      ...(part.scrollWidth > part.clientWidth + 1 ? [`${name} overflows`] : []),
      ...parts
        .slice(i + 1)
        .filter(
          ({ box: other }) =>
            box.left < other.right - 1 &&
            other.left < box.right - 1 &&
            box.top < other.bottom - 1 &&
            other.top < box.bottom - 1,
        )
        .map(other => `${name} overlaps ${other.name}`),
    ]);
  }, size);
}
/** Check and photograph one page at each size, then return to its own size. */
async function look(page: Page, name: string) {
  const own = page.viewportSize();
  assert(own);
  await page.bringToFront();
  for (const [size, viewport] of Object.entries(sizes)) {
    await page.setViewportSize(viewport);
    // Two frames give the new size to the canvas.
    await page.evaluate(async () => {
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    });
    // The new picture fades in after a turn.
    await page.waitForTimeout(shots ? 1000 : 0);
    if (shots) await page.screenshot({ path: `${shots}/${name}-${size}.png` });
    assert.deepEqual(await checkLayout(page), [], `${name} at ${size}`);
  }
  await page.setViewportSize(own);
}

/** Lines of a lighthouse on a rock, in parts of the pane. */
const picture: [number, number][][] = [
  [
    [0.44, 0.78],
    [0.47, 0.34],
    [0.57, 0.34],
    [0.6, 0.78],
    [0.44, 0.78],
  ],
  [
    [0.45, 0.34],
    [0.59, 0.34],
  ],
  [
    [0.48, 0.34],
    [0.48, 0.24],
    [0.56, 0.24],
    [0.56, 0.34],
  ],
  [
    [0.46, 0.24],
    [0.52, 0.15],
    [0.58, 0.24],
    [0.46, 0.24],
  ],
  [
    [0.46, 0.5],
    [0.58, 0.46],
  ],
  [
    [0.45, 0.64],
    [0.59, 0.6],
  ],
  [
    [0.61, 0.27],
    [0.86, 0.17],
  ],
  [
    [0.62, 0.3],
    [0.88, 0.34],
  ],
  [
    [0.43, 0.27],
    [0.18, 0.17],
  ],
  [
    [0.42, 0.3],
    [0.16, 0.34],
  ],
  [
    [0.3, 0.86],
    [0.38, 0.78],
    [0.66, 0.78],
    [0.74, 0.87],
  ],
  [
    [0.08, 0.88],
    [0.13, 0.85],
    [0.18, 0.88],
    [0.23, 0.85],
    [0.28, 0.88],
  ],
  [
    [0.76, 0.88],
    [0.81, 0.85],
    [0.86, 0.88],
    [0.91, 0.85],
  ],
];
type Path = { x: number; y: number }[];
/** Turn the parts into page points, with steps between them. */
async function pathOn(page: Page, line: [number, number][], steps = 6): Promise<Path> {
  const box = await page.locator("#pane").boundingBox();
  assert(box);
  const at = ([x, y]: [number, number]) => ({ x: box.x + x * box.width, y: box.y + y * box.height });
  const points = line.map(at);
  return points.flatMap((point, i) => {
    const last = points[i - 1];
    if (!last) return [point];
    return Array.from({ length: steps }, (_, step) => ({
      x: last.x + ((point.x - last.x) * (step + 1)) / steps,
      y: last.y + ((point.y - last.y) * (step + 1)) / steps,
    }));
  });
}
const touch = (
  session: CDPSession,
  type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
  points: object[],
) => session.send("Input.dispatchTouchEvent", { type, touchPoints: points as { x: number; y: number }[] });
async function finger(session: CDPSession, path: Path) {
  const [first, ...rest] = path;
  assert(first);
  await touch(session, "touchStart", [{ ...first, id: 1 }]);
  for (const point of rest) await touch(session, "touchMove", [{ ...point, id: 1 }]);
  await touch(session, "touchEnd", []);
}
/** The whole lines that the room holds. */
function lines() {
  const result: Point[][] = [];
  for (const { more, points } of state.strokes) {
    if (more) result.at(-1)?.push(...decode(points));
    else result.push(decode(points));
  }
  return result;
}
function near(point: Point | undefined, [x, y]: [number, number], reason: string) {
  assert(point, reason);
  const apart = Math.hypot(point.x / grid - x, point.y / grid - y);
  assert(apart < 0.02, `${reason}: ${point.x / grid}, ${point.y / grid}`);
}
/** Read how dark the glass is at one place once the page has drawn it. Fog is bright and a line is dark. */
const light = (page: Page, [x, y]: [number, number]) =>
  page.evaluate(
    async ([x, y]) => {
      // The page puts new ink on the canvas in its next frame. Do not wait longer, or a late line would pass.
      for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
      const canvas = document.querySelector("canvas") as HTMLCanvasElement;
      const data = canvas
        .getContext("2d")
        ?.getImageData(Math.round(x * canvas.width), Math.round(y * canvas.height), 1, 1).data;
      return ((data?.[0] ?? 0) + (data?.[1] ?? 0) + (data?.[2] ?? 0)) / 3;
    },
    [x, y] as const,
  );
/** Tell whether the empty guess box has the same colour near its top edge and near its bottom edge. */
async function flat(page: Page) {
  const box = await page.locator("#guess").boundingBox();
  assert(box);
  const clip = { x: box.x + box.width * 0.7, y: box.y + 2, width: 2, height: box.height - 4 };
  const shot = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    context?.drawImage(image, 0, 0);
    const row = (y: number) => String(context?.getImageData(0, y, 1, 1).data);
    return row(0) === row(image.height - 1);
  }, `data:image/png;base64,${shot}`);
}

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;

  // The first player waits for two friends.
  const ana = await open(url, phone, "Ana");
  await ana.getByRole("button", { name: "Create room" }).click();
  await says(ana, "1 of 3 players are here. Open Room at the top right to invite friends.");
  const start = (page: Page) => page.getByRole("button", { name: /^(Start|Play again)$/ });
  assert.equal(await start(ana).isDisabled(), true);
  await options(ana).click();
  const invite = await ana.getByRole("textbox", { name: "Invite code" }).inputValue();
  await ana.getByRole("button", { name: "Back to game" }).click();
  const bo = await open(url, { viewport: sizes.desktop }, "Bo");
  await join(bo, invite);
  const cy = await open(url, { ...phone, viewport: sizes.landscape }, "Cy");
  await join(cy, invite);
  const pages = [ana, bo, cy];
  for (const page of pages) await says(page, /^3 players are here\. Anyone can start\./);
  await look(ana, "lobby");

  // The keyboard starts the round. Only the drawer has the word.
  await start(bo).focus();
  await bo.keyboard.press("Enter");
  await says(ana, /^Draw with a finger/);
  const word = (page: Page) => page.locator("#word");
  assert.equal((await word(ana).innerText()).replace(/\s+/g, " "), "Draw lighthouse");
  for (const page of [bo, cy]) {
    await says(page, "\u2068Ana\u2069 draws. What is it?");
    assert.match((await word(page).innerText()).replace(/\s+/g, " "), /^Guess 10 letters$/);
    assert.equal(await page.getByRole("button", { name: "Undo" }).isVisible(), false);
  }

  // Draw with a finger. The page shows the ink at once, also while the room loses commands.
  const touches = await ana.context().newCDPSession(ana);
  await ana.bringToFront();
  lost = 0;
  lose = 6;
  for (const line of picture) await finger(touches, await pathOn(ana, line));
  assert((await light(ana, [0.52, 0.34])) < 130, "The drawer must see the ink at once");
  await until(
    () => lines().length === picture.length && (lines().at(-1)?.at(-1)?.x ?? 0) > grid * 0.9,
    "The room did not get every line",
  );
  assert(lost >= 4, "The room must lose some commands");
  for (const [i, line] of picture.entries()) {
    near(lines()[i]?.[0], line[0] as [number, number], `start of line ${i}`);
    near(lines()[i]?.at(-1), line.at(-1) as [number, number], `end of line ${i}`);
  }

  // A second finger does not join the line, also after the first one lost the capture. A player who comes and goes makes the room forget commands.
  const before = lines().length;
  const slow = await pathOn(
    ana,
    [
      [0.1, 0.5],
      [0.3, 0.5],
    ],
    20,
  );
  const other = await pathOn(
    ana,
    [
      [0.9, 0.6],
      [0.7, 0.65],
    ],
    20,
  );
  const endpoint = `ws://127.0.0.1:${address.port}/play`;
  const code = invite.replaceAll(" ", "");
  const release = (page: Page) =>
    page.evaluate(() =>
      document
        .querySelector("canvas")
        ?.releasePointerCapture((window as unknown as { pointer: number }).pointer),
    );
  for (const page of [ana, bo])
    await page.evaluate(() =>
      document.querySelector("canvas")?.addEventListener("pointerdown", event => {
        if (event.isPrimary) Object.assign(window, { pointer: event.pointerId });
      }),
    );
  await touch(touches, "touchStart", [{ ...slow[0], id: 1 }]);
  const extra = peer(endpoint, { type: "join", invite: code });
  for (const [i, point] of slow.entries()) {
    if (i === 3) await release(ana);
    const second = i > 5 ? [{ ...other[i], id: 2 }] : [];
    if (i === 6) await touch(touches, "touchStart", [{ ...point, id: 1 }, ...second]);
    await touch(touches, "touchMove", [{ ...point, id: 1 }, ...second]);
    if (i === 12) {
      await extra.until(() => true, 30_000);
      extra.socket.close();
    }
  }
  await touch(touches, "touchEnd", []);
  await until(
    () => lines().length === before + 1 && (lines().at(-1)?.at(-1)?.x ?? 0) > grid * 0.29,
    "Lost ink",
  );
  assert(
    lines()
      .at(-1)
      ?.every(({ y }) => Math.abs(y / grid - 0.5) < 0.01),
    "The second finger moved the line",
  );
  // A cancelled touch keeps its ink and does not block the next line.
  const short = await pathOn(ana, [
    [0.1, 0.6],
    [0.2, 0.6],
  ]);
  await touch(touches, "touchStart", [{ ...short[0], id: 1 }]);
  await touch(touches, "touchMove", [{ ...short[4], id: 1 }]);
  await touch(touches, "touchCancel", []);
  await finger(
    touches,
    await pathOn(ana, [
      [0.1, 0.65],
      [0.1, 0.65],
    ]),
  );
  await until(() => lines().length === before + 3, "A cancelled touch blocked the pen");
  assert((await light(ana, [0.1, 0.65])) < 130, "A tap must leave a dot");
  for (let count = before + 2; count >= before; count--) {
    await ana.getByRole("button", { name: "Undo" }).tap();
    await until(() => lines().length === count, "Undo did not remove one line");
  }

  // Every page shows the same picture.
  for (const page of [bo, cy])
    await until(async () => (await light(page, [0.57, 0.34])) < 130, "A guesser did not see the drawing");
  assert((await light(cy, [0.3, 0.6])) > 150, "The rest of the glass must stay foggy");
  await look(ana, "drawing");

  // Guess with the keyboard only. The log is text, and a close guess shows no word.
  await bo.bringToFront();
  await bo.getByRole("textbox", { name: "Your guess" }).focus();
  await bo.keyboard.type("tower");
  await bo.keyboard.press("Enter");
  await ana.locator("#log li").filter({ hasText: "Bo tower" }).waitFor();
  await bo.keyboard.type("lighthuse");
  await bo.keyboard.press("Enter");
  await says(bo, /^So close!/);
  await cy.locator("#log li").filter({ hasText: "Bo is very close" }).waitFor({ state: "attached" });
  await look(cy, "guessing");
  await cy.bringToFront();
  await cy.setViewportSize(sizes.phone);
  assert(await flat(cy), "The window throws its shadow on the guess box");
  await cy.setViewportSize(sizes.landscape);
  await cy.getByRole("textbox", { name: "Your guess" }).fill("Lighthouse");
  await cy.getByRole("button", { name: "Guess" }).tap();
  await says(cy, "You found it! Wait for the others.");
  // Bo has found nothing yet. No text, attribute or stored value of that page has the word.
  const leak = await bo.evaluate(() => {
    const field = document.querySelector<HTMLInputElement>("#guess");
    return (
      document.documentElement.outerHTML +
      JSON.stringify([field?.value, { ...localStorage }, { ...sessionStorage }])
    ).toLowerCase();
  });
  assert(!leak.includes("lighthouse"), "The page of a guesser holds the word");

  // A reload and an outage bring back the whole picture and the found state.
  await cy.reload();
  await says(cy, "You found it! Wait for the others.");
  await until(async () => (await light(cy, [0.57, 0.34])) < 130, "The reload lost the drawing");
  await ana.context().setOffline(true);
  await says(bo, "\u2068Ana\u2069 lost the connection. The turn ends soon.");
  await ana.context().setOffline(false);
  await says(ana, /^Draw with a finger/);
  await ana.bringToFront();
  await finger(
    touches,
    await pathOn(ana, [
      [0.2, 0.55],
      [0.3, 0.6],
    ]),
  );
  await until(() => lines().length === before + 1, "The drawer could not go on after the outage");

  await bo.bringToFront();
  await bo.getByRole("textbox", { name: "Your guess" }).fill("the light house");
  await bo.keyboard.press("Enter");
  for (const page of pages) {
    await says(page, "Everyone here found the word!");
    await word(page)
      .filter({ hasText: /^It was lighthouse$/ })
      .waitFor();
  }
  assert.deepEqual(
    state.players.slice(0, 3).map(({ score }) => score),
    [50, 100, 100],
  );
  await look(bo, "turn-end");

  // Bo draws with a mouse and a pen. A lost capture and a new window size do not break the line.
  hurry = true;
  await says(bo, /^Draw with a finger/);
  await bo.bringToFront();
  const [from, ...way] = await pathOn(bo, [
    [0.2, 0.3],
    [0.4, 0.3],
  ]);
  assert(from);
  await bo.mouse.move(from.x, from.y);
  await bo.mouse.down();
  for (const { x, y } of way) await bo.mouse.move(x, y);
  await release(bo);
  await bo.setViewportSize({ width: 1000, height: 640 });
  for (const { x, y } of await pathOn(bo, [
    [0.4, 0.3],
    [0.4, 0.6],
  ]))
    await bo.mouse.move(x, y);
  await bo.mouse.up();
  await until(() => lines()[0]?.some(({ y }) => y > grid * 0.58) ?? false, "The lost capture ended the line");
  assert.equal(lines().length, 1);
  near(lines()[0]?.[0], [0.2, 0.3], "start");
  near(lines()[0]?.at(-1), [0.4, 0.6], "end");
  assert(
    lines()[0]?.every(({ x, y }) => x / grid < 0.42 && y / grid < 0.62),
    "The resize moved the line",
  );
  // The mouse has no button down, so a move draws nothing.
  await bo.mouse.move(100, 300);
  await bo.keyboard.press("b");
  const pen = await bo.context().newCDPSession(bo);
  const stroke = await pathOn(bo, [
    [0.6, 0.2],
    [0.6, 0.8],
  ]);
  for (const [i, point] of stroke.entries())
    await pen.send("Input.dispatchMouseEvent", {
      type: i ? "mouseMoved" : "mousePressed",
      ...point,
      button: "left",
      buttons: 1,
      clickCount: 1,
      pointerType: "pen",
    });
  const tip = stroke.at(-1);
  assert(tip);
  await pen.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    ...tip,
    button: "left",
    clickCount: 1,
    pointerType: "pen",
  });
  await until(
    () => lines().length === 2 && (lines()[1]?.at(-1)?.y ?? 0) > grid * 0.78,
    "The pen did not draw",
  );
  assert.equal(state.strokes.at(-1)?.wide, true);
  // Clear comes after the ink and before the next line, whatever the pace.
  await bo.keyboard.press("c");
  await bo.mouse.click(from.x, from.y);
  await until(() => lines().length === 1 && pointsIn(state.strokes) === 1, "Clear and ink came out of order");
  await bo.setViewportSize(sizes.desktop);

  // A phone turns while a finger is down. The same line goes on in the new shape.
  hurry = true;
  await says(ana, /^Time is up/);
  hurry = true;
  await says(cy, /^Draw with a finger/);
  await cy.bringToFront();
  const turned = await cy.context().newCDPSession(cy);
  const wide = await pathOn(cy, [
    [0.2, 0.2],
    [0.5, 0.2],
  ]);
  await touch(turned, "touchStart", [{ ...wide[0], id: 1 }]);
  for (const point of wide.slice(1)) await touch(turned, "touchMove", [{ ...point, id: 1 }]);
  await until(() => (lines()[0]?.at(-1)?.x ?? 0) > grid * 0.48, "The line did not start");
  await cy.setViewportSize(sizes.phone);
  await until(async () => {
    const box = await cy.locator("#pane").boundingBox();
    return !!box && box.width < 380;
  }, "The phone did not turn");
  const tall = await pathOn(cy, [
    [0.5, 0.2],
    [0.5, 0.7],
  ]);
  for (const point of tall) await touch(turned, "touchMove", [{ ...point, id: 1 }]);
  await touch(turned, "touchEnd", []);
  if (!lines()[0]?.some(({ y }) => y > grid * 0.68)) {
    // Chromium can cancel a touch when the page turns. A new line must then work at once.
    await finger(turned, tall);
  }
  await until(
    () => lines().some(line => line.some(({ y }) => y > grid * 0.68)),
    "The turned phone cannot draw",
  );
  assert(
    lines()
      .flat()
      .every(({ x, y }) => x / grid < 0.52 && y / grid < 0.72),
    "The turn moved the line",
  );

  // A pane with the most strokes says so, and a new line does not join the last dot.
  dots = maxStrokes;
  await says(cy, /^The pane is full/);
  await finger(
    turned,
    await pathOn(cy, [
      [0.3, 0.3],
      [0.6, 0.3],
    ]),
  );
  // Chromium can drop a tap directly after a swipe, so use the key.
  await cy.keyboard.press("z");
  await until(() => state.strokes.length === maxStrokes - 1, "Undo did not remove one dot");
  assert.equal(pointsIn(state.strokes), maxStrokes - 1, "A refused line joined the last one");

  // Four players and more fit each layout. The round then ends with the result on every page.
  const di = await open(url, { ...phone, viewport: { width: 360, height: 640 } }, "Wolfgang Amadeus Moz");
  await join(di, invite);
  await says(di, "\u2068Cy\u2069 draws. What is it?");
  const extras = [
    // The seat of the player who came and went is still reserved.
    peer(endpoint, { type: "resume", token: extra.seat.token }),
    ...["Friend number 1", "Friend number 2", "<b>Eve</b>"].map(name =>
      peer(endpoint, { type: "join", invite: code, name }),
    ),
  ];
  await until(() => state.players.every(({ active }) => active), "The room did not fill");
  await look(di, "eight");
  assert.deepEqual(await checkLayout(di), [], "eight at 360x640");
  // A name and a guess are text and never markup.
  const eve = extras[3];
  assert(eve);
  eve.send({ turn: state.turn, n: 0, guess: "<i>tower</i>" });
  await di.locator("#log li").filter({ hasText: "<b>Eve</b> <i>tower</i>" }).waitFor({ state: "attached" });
  assert.equal(await di.locator("#log i, #scores b").count(), 0);
  hurry = true;
  await says(di, /^Time is up/);
  hurry = true;
  for (const page of [...pages, di]) await start(page).waitFor();
  for (const page of [bo, cy]) await page.locator("#heading").filter({ hasText: "share the win!" }).waitFor();
  assert.equal(await bo.locator("#standings li").count(), state.result.length);
  assert.equal(state.result.length, 8);
  await look(bo, "final");
  for (const { socket } of extras) socket.close();
  await start(di).tap();
  await says(ana, /^Draw with a finger/);
  assert.equal(state.round, 2);
  assert.deepEqual(state.strokes, []);

  // The player who draws leaves. That page shows no word and no ink, and the others play on.
  const spot: [number, number] = [0.1, 0.65];
  await ana.bringToFront();
  await finger(touches, await pathOn(ana, [spot, spot]));
  await until(() => lines().length === 1, "The room did not get the dot");
  await until(async () => (await light(ana, spot)) < 130, "The drawer must see the dot");
  assert.equal((await word(ana).innerText()).replace(/\s+/g, " "), `Draw ${state.word}`);
  await options(ana).click();
  await ana.getByRole("button", { name: "Leave room" }).tap();
  await ana.getByRole("button", { name: "Leave room" }).tap();
  await ana.getByText("You left the room.").waitFor();
  await says(ana, "Create a room or join your friends.");
  assert.equal((await word(ana).innerText()).trim(), "");
  assert.equal(await ana.getByRole("button", { name: "Undo" }).isVisible(), false);
  await until(async () => (await light(ana, spot)) > 150, "The page kept the drawing");
  await until(() => state.players[0]?.active === false, "The room kept the player who left");
  const left = rooms.list()[0]?.tick ?? 0;
  await until(() => (rooms.list()[0]?.tick ?? 0) > left + 2, "The match did not go on");

  // A new player takes that seat. The old turn ends first, so the seat never shows its word during a turn.
  const secrets: string[] = [];
  let views = 0;
  const fay = await open("about:blank", { viewport: sizes.desktop });
  fay.on("websocket", socket =>
    socket.on("framereceived", ({ payload }) => {
      const { fields } = JSON.parse(String(payload));
      if (!fields) return;
      views++;
      if (fields.phase === "draw" && fields.word) secrets.push(fields.word);
    }),
  );
  await fay.goto(url);
  await join(fay, invite);
  await until(() => state.players[0]?.active === true, "The new player did not get the first seat");
  await says(fay, "The drawer left, so this turn gives no points.");
  hurry = true;
  await says(fay, "\u2068Bo\u2069 draws. What is it?");
  assert.match((await word(fay).innerText()).replace(/\s+/g, " "), /^Guess [\d +]+ letters$/);
  await until(async () => (await light(fay, spot)) > 150, "The new player saw the old drawing");
  assert(views > 0);
  assert.deepEqual(secrets, []);

  // The first seat also brings the invite and the rights of the creator. The removed player draws in this turn.
  await options(fay).click();
  assert.equal(await fay.getByRole("textbox", { name: "Invite code" }).inputValue(), invite);
  assert.equal((await word(bo).innerText()).replace(/\s+/g, " "), `Draw ${state.word}`);
  await fay.getByRole("button", { name: "Players", exact: true }).click();
  await fay.getByRole("button", { name: "Remove \u2068Bo\u2069" }).click();
  await fay.getByRole("button", { name: "Remove player", exact: true }).click();
  await bo.getByText("The host removed you from this room.").waitFor();
  assert.equal((await word(bo).innerText()).trim(), "");
  await until(() => state.players[1]?.active === false, "The player was not removed");
  await fay.getByRole("button", { name: "Back", exact: true }).click();
  await fay.getByRole("button", { name: "End match" }).click();
  await fay.getByRole("button", { name: "End for everyone" }).click();
  for (const page of [bo, cy, di, fay]) await says(page, "Create a room or join your friends.");
  assert.equal((await word(bo).innerText()).trim(), "");
  assert.deepEqual(errors, []);
  console.log("Foggy Pane browser check passed");
} finally {
  await browser.close();
  await rooms.stop();
  for (const socket of sockets.clients) socket.terminate();
  server.close();
}
