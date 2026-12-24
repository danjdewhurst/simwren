import assert from "node:assert/strict";
import { cpSync, readFileSync } from "node:fs";
import type { TestContext } from "node:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { launchChrome } from "./chrome.ts";
import { startDev } from "./dev-process.ts";
import { fixture } from "./project-fixture.ts";

/** Run `simwren dev` on the starter with one browser context. Collect the page errors. */
async function withStarter(
  browser: Browser,
  flags: string[],
  action: (game: {
    context: BrowserContext;
    url: string;
    write(name: string, text: string): void;
    read(name: string): string;
    until: Awaited<ReturnType<typeof startDev>>["until"];
  }) => Promise<void>,
) {
  const cleanups: (() => unknown)[] = [];
  // The fixture needs only these two members of a test context.
  const t = {
    after: (action: () => unknown) => void cleanups.unshift(action),
    signal: AbortSignal.timeout(600000),
  } as unknown as TestContext;
  const errors: string[] = [];
  try {
    const { cwd, bin, file, write } = fixture(t);
    for (const name of ["game.ts", "simwren.ts", "client.ts", "index.html"])
      cpSync(`templates/starter/${name}`, file(name));
    const { child, exited, port, until } = await startDev(t, cwd, bin, flags);
    t.after(async () => {
      child.kill("SIGTERM");
      await exited;
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    t.after(() => context.close());
    context.setDefaultTimeout(60000);
    context.on("weberror", event => errors.push(String(event.error())));
    await action({
      context,
      url: `http://127.0.0.1:${port}/`,
      write,
      read: name => readFileSync(file(name), "utf8"),
      until,
    });
  } finally {
    for (const cleanup of cleanups) await cleanup();
  }
  assert.deepEqual(errors, []);
}

const status = (page: Page, text: string) => page.locator("#status").filter({ hasText: text }).waitFor();

/** Two tabs keep their seats in ten reloads. A copy of a tab gets a seat of its own. */
export async function seatMemory(browser: Browser) {
  await withStarter(browser, [], async ({ context, url, write, read }) => {
    const [a, b] = [await context.newPage(), await context.newPage()];
    await a.goto(url);
    await status(a, "Player 1");
    await b.goto(url);
    await status(b, "Player 2");

    // The room gets the key in its URL only. The page keeps the class and the constants of WebSocket.
    const kept = await a.evaluate(() => {
      const socket = new WebSocket("/other?x=1");
      const known = [socket instanceof WebSocket, WebSocket.OPEN, socket.url];
      socket.close();
      return [...known, sessionStorage.length];
    });
    assert.deepEqual(kept, [true, 1, `${url.replace("http", "ws")}other?x=1`, 0]);

    const html = read("index.html");
    for (let build = 2; build <= 11; build++) {
      // Join in both orders. The second tab waits at its request until the first one plays.
      const [first, second] = build % 2 ? [a, b] : [b, a];
      let release = () => {};
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      await second.route(url, async route => {
        await held;
        await route.continue();
      });
      write("index.html", `${html}<!-- ${build} -->`);
      await first.locator(`script[data-simwren-generation="${build}"]`).waitFor({ state: "attached" });
      await status(first, first === a ? "Player 1" : "Player 2");
      release();
      await second.locator(`script[data-simwren-generation="${build}"]`).waitFor({ state: "attached" });
      await status(second, second === a ? "Player 1" : "Player 2");
      await second.unroute(url);
    }
    await Promise.all([status(a, "Your turn"), status(b, "Rival’s turn")]);

    // A reload of one tab, then a copy of a tab. The browser copies sessionStorage to a page that it opens.
    await b.reload();
    await status(b, "Player 2");
    const opening = context.waitForEvent("page");
    await a.evaluate(() => void window.open("/"));
    const copy = await opening;
    await status(copy, "Room full");
    await b.close();
    await copy.reload();
    await status(copy, "Player 2");
    await status(a, "Player 1");
  });
}

if (import.meta.main) {
  const browser = await launchChrome();
  try {
    await seatMemory(browser);
    console.log("Two tabs kept their seats in ten reloads.");
  } finally {
    await browser.close();
  }
}
