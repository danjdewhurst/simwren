import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, readFileSync } from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { join } from "node:path";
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
    const value = (flag: string) => Number(flags[flags.indexOf(flag) + 1]);
    const extra = flags.includes("--lag") ? { lag: value("--lag"), jitter: value("--jitter") } : {};
    const { child, exited, port, until } = await startDev(t, cwd, bin, flags, extra);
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
  // One check breaks the page on purpose.
  assert.deepEqual(
    errors.filter(error => !error.includes("test lamp")),
    [],
  );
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

/**
 * Pass connections to the dev host, but deliver each room message and each close late, like a busy host.
 * The dev host checks its own port, so the proxy writes that port into the headers. Both have five digits.
 */
async function lateHost(target: number, ms: number) {
  const proxy = createServer(client => {
    const server = connect(target, "127.0.0.1");
    let late = false;
    const pass = (action: () => void) => (late ? void setTimeout(action, ms) : action());
    client.on("data", data => {
      const text = data.toString("latin1");
      const sent = late ? data : Buffer.from(text.replaceAll(`:${port}`, `:${target}`), "latin1");
      pass(() => server.write(sent));
      if (text.startsWith("GET /play")) late = true;
    });
    client.on("close", () => pass(() => server.destroy()));
    client.on("error", () => {});
    server.on("error", () => client.destroy());
    server.on("close", () => client.destroy());
    server.pipe(client);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const { port } = proxy.address() as AddressInfo;
  return { proxy, port };
}

/** The seats page never shows the wrong player, waits for a busy host and shows the errors of its frames. */
export async function seatFailures(browser: Browser) {
  const frame = (page: Page, slot: number) => page.frameLocator(`iframe[name="simwren-seat-${slot}"]`);
  const shows = (page: Page, slot: number, text: string) =>
    frame(page, slot).locator("#status").filter({ hasText: text }).waitFor();
  const checks: Record<string, Parameters<typeof withStarter>[2]> = {
    async busy({ context, url }) {
      const { proxy, port } = await lateHost(Number(new URL(url).port), 700);
      try {
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${port}/simwren-dev/seats`);
        await Promise.all([shows(page, 0, "Your turn"), shows(page, 1, "Rival")]);
        await frame(page, 0).locator("#one").click();
        await frame(page, 1).locator("#count").filter({ hasText: "10 lights" }).waitFor();
        await page.getByRole("button", { name: "Restart match" }).click();
        await frame(page, 1).locator("#count").filter({ hasText: "11 lights" }).waitFor();
        await Promise.all([shows(page, 0, "Your turn"), shows(page, 1, "Rival")]);
        assert.equal(await page.getByText("Room full").count(), 0);
        await page.close();
      } finally {
        proxy.close();
      }
    },
    async lag({ context, url, write, read, until }) {
      const page = await context.newPage();
      await page.goto(`${url}simwren-dev/seats`);
      await Promise.all([shows(page, 0, "Your turn"), shows(page, 1, "Rival")]);
      await page.locator("[data-simwren-dev] .pill .lag").filter({ hasText: "Lag 300 ms" }).waitFor();
      const lights = (slot: number, count: number) =>
        frame(page, slot)
          .locator("#count")
          .filter({ hasText: `${count} lights` })
          .waitFor();
      const started = Date.now();
      await frame(page, 0).locator("#one").click();
      await lights(1, 10);
      // At least 200 ms to the room and 200 ms to the other player.
      assert(Date.now() - started >= 399);
      // The debugger reads the same match without a delay, and it replays.
      const debug = await context.newPage();
      await debug.goto(`${url}simwren-dev/debugger`);
      await debug.getByRole("button", { name: "Open the current match" }).click();
      await debug.locator("main pre").filter({ hasText: '"lights": 10' }).waitFor();
      await debug.getByRole("button", { name: "Replay with current rules" }).click();
      await debug.getByText(/^Replay matches all \d+ ticks\.$/).waitFor();
      await debug.close();
      // Both frames return to their players after a reload.
      write("index.html", `${read("index.html")}<!-- edited -->`);
      await until(({ generation }) => generation === 2);
      for (const slot of [0, 1])
        await frame(page, slot).locator('script[data-simwren-generation="2"]').waitFor({ state: "attached" });
      await Promise.all([shows(page, 0, "Player 1 · Your turn"), shows(page, 1, "Player 2 · Rival")]);
    },
    async keep({ context, url, write, read, until }) {
      const page = await context.newPage();
      await page.goto(`${url}simwren-dev/seats`);
      const lights = (count: number) =>
        Promise.all(
          [0, 1].map(slot =>
            frame(page, slot)
              .locator("#count")
              .filter({ hasText: `${count} lights` })
              .waitFor(),
          ),
        );
      const notice = page.locator("[data-simwren-dev] .match");
      const html = read("index.html");
      let build = 1;
      async function save(name: string, text: string) {
        write(name, text);
        build++;
        const status = await until(({ generation, match }) => generation === build && match !== undefined);
        await notice
          .filter({ hasText: status.match?.kept ? "Kept the match" : "Started a new match" })
          .waitFor();
        return status.match;
      }
      for (let attempt = 1; ; attempt++) {
        await Promise.all([shows(page, 0, "Your turn"), shows(page, 1, "Rival")]);
        await frame(page, 0).locator("#one").click();
        await lights(10);
        const match = await save("index.html", `${html}<!-- ${attempt} -->`);
        if (match?.kept) break;
        // The frames of a very busy host can miss the five seconds. Then the match starts again.
        assert.equal(match?.reason, "a player did not come back");
        assert(attempt < 6, "no match was kept");
        await lights(11);
      }
      await lights(10);
      await Promise.all([shows(page, 0, "Player 1 · Rival"), shows(page, 1, "Player 2 · Your turn")]);
      // The button starts a new match for both players without a reload, and the message goes away.
      await notice.getByRole("button", { name: "Restart match" }).click();
      await lights(11);
      await notice.waitFor({ state: "hidden" });
      await frame(page, 0).locator("#one").click();
      await lights(10);
      const rules = read("simwren.ts");
      const changed = await save(
        "simwren.ts",
        rules.replace("{ ...game, initial", "{ ...game, slots: 1, initial"),
      );
      assert.deepEqual(changed, { kept: false, reason: "the number of seats changed from 2 to 1" });
      assert.equal(await notice.getByRole("button", { name: "Restart match" }).isHidden(), true);
      await notice.getByRole("button", { name: "Hide this message" }).click();
      await notice.waitFor({ state: "hidden" });
      await page.locator("[data-simwren-dev] .pill").click();
      await page
        .locator("[data-simwren-dev] .panel .kept")
        .filter({ hasText: "changed from 2 to 1" })
        .waitFor();
      await page.locator("[data-simwren-dev] .pill").click();
      // Two saves in a row start a new match for the same reason. A closed message does not hide the next one.
      const single = read("simwren.ts");
      const other = single.replace("match: randomUUID()", "match: randomUUID(), extra: 1");
      assert.notEqual(other, single);
      for (const text of [other, single]) {
        const count = frame(page, 0).locator("#count");
        await count.filter({ hasText: "11 lights" }).waitFor();
        await frame(page, 0).locator("#one").click();
        await count.filter({ hasText: "10 lights" }).waitFor();
        const match = await save("simwren.ts", text);
        assert.deepEqual(match, { kept: false, reason: "$.extra changed in the initial state" });
        await notice.getByRole("button", { name: "Hide this message" }).click();
        await notice.waitFor({ state: "hidden" });
      }
    },
    async crowd({ context, url, write, read, until }) {
      write(
        "client.ts",
        `${read("client.ts")}
const practice = room.practice(Array(9).fill(() => null));
Object.assign(globalThis, { bot: () => practice.start() });`,
      );
      write("simwren.ts", read("simwren.ts").replace("{ ...game, initial", "{ ...game, slots: 9, initial"));
      await until(({ slots, building, build }) => slots === 9 && !building && build.ok);
      const page = await context.newPage();
      await page.goto(`${url}simwren-dev/seats`);
      for (let slot = 0; slot < 8; slot++) await shows(page, slot, `Player ${slot + 1}`);
      // The room refuses the bot, because a frame can hold only its own seat. The player stays.
      const refused = page
        .waitForEvent("websocket", socket => socket.url().endsWith(".extra"))
        .then(socket => socket.waitForEvent("close"));
      const player = page.frame("simwren-seat-0");
      let loads = 0;
      page.on("framenavigated", loaded => {
        if (loaded === player) loads++;
      });
      assert.equal(await player?.evaluate("bot()"), true);
      await refused;
      // The page would load the frame of a full room again after half a second.
      await page.waitForTimeout(1500);
      assert.equal(loads, 0);
      assert.equal(await page.locator("figure .note").first().innerText(), "");
    },
    async practice({ context, url, write, read, until }) {
      const bot = (slot: number) =>
        `s => s.turn === ${slot} ? { match: s.match, step: s.step, take: 1 } : null`;
      write(
        "client.ts",
        `${read("client.ts")}
const practice = room.practice([${bot(0)}, ${bot(1)}]);
Object.assign(globalThis, {
  bot: () => practice.start(),
  again() {
    room.close();
    connect<State, Move>(() => {}, () => {});
  },
});`,
      );
      const { generation } = await until(
        ({ generation, building, build }) => generation > 1 && !building && build.ok,
      );
      const page = await context.newPage();
      const marks: boolean[] = [];
      const builds: number[] = [];
      page.on("websocket", socket => {
        if (!socket.url().includes("/play")) return;
        marks.push(/simwren-tab=\w+\.extra$/.test(socket.url()));
        builds.push(Number(/simwren-build=(\d+)&simwren-tab=/.exec(socket.url())?.[1]));
      });
      await page.goto(url);
      await status(page, "Player 1");
      for (let reload = 0; reload < 2; reload++) {
        await page.evaluate("bot()");
        await status(page, "Your turn");
        await page.reload();
        await status(page, "Player 1 · Open a second tab");
      }
      await page.evaluate("bot()");
      await status(page, "Your turn");
      await page.locator("#one").click();
      await page.locator("#count").filter({ hasNotText: "11 lights" }).waitFor();
      write("index.html", `${read("index.html")}<!-- edited -->`);
      const { match } = await until(
        status => status.generation === generation + 1 && status.match !== undefined,
      );
      assert.deepEqual(match, {
        kept: false,
        reason: "a practice bot played. Use dev --bots to keep a match with bots",
      });
      await page
        .locator(`script[data-simwren-generation="${generation + 1}"]`)
        .waitFor({ state: "attached" });
      await status(page, "Player 1 · Open a second tab");
      // Only the bots have the mark. A page that connects again is the player.
      const again = page.waitForEvent("websocket");
      await page.evaluate("again()");
      await again;
      assert.deepEqual(marks, [false, true, false, true, false, true, false, false]);
      // Each socket names the build of its page.
      assert.deepEqual(builds, [...Array(6).fill(generation), generation + 1, generation + 1]);
    },
    async pages({ context, url, write, until }) {
      for (const [name, text] of Object.entries(privateGame)) write(name, text);
      const { generation } = await until(
        ({ generation, building, build }) => generation > 1 && !building && build.ok,
      );
      const page = await context.newPage();
      await page.goto(`${url}simwren-dev/seats`);
      for (let attempt = 1; ; attempt++) {
        await Promise.all([shows(page, 0, "Player 1 · heron"), shows(page, 1, "Player 2 · otter")]);
        await frame(page, 1).locator("#one").click();
        await shows(page, 0, "played otter");
        // A second page has the same frames, but no seat.
        const other = await context.newPage();
        const views: string[] = [];
        let refused = () => {};
        other.on("websocket", socket => {
          if (!socket.url().includes("/play")) return;
          socket.on("framereceived", ({ payload }) => {
            views.push(String(payload));
            refused();
          });
          socket.on("close", () => refused());
        });
        await other.goto(`${url}simwren-dev/seats`);
        await other.getByText("Room full").nth(1).waitFor();
        assert.deepEqual(views, []);
        // After the save, the second page connects before the first one.
        const connected = new Promise<void>(resolve => {
          refused = resolve;
        });
        await page.route(url, async route => {
          await connected;
          await route.continue();
        });
        write("index.html", `${privateGame["index.html"]}<!-- ${attempt} -->`);
        const { match } = await until(
          status => status.generation === generation + attempt && status.match !== undefined,
        );
        await page.unroute(url);
        // It can start a new match when the seats wait no longer. It never sees the match of the first page.
        for (const text of views) assert.deepEqual(JSON.parse(text).state.played, []);
        await other.close();
        if (match?.kept) break;
        assert(attempt < 6, "no match was kept");
        await page.locator("header").getByRole("button", { name: "Restart match" }).click();
      }
      await Promise.all([
        shows(page, 0, "Player 1 · heron · played otter"),
        shows(page, 1, "Player 2 · otter · played otter"),
      ]);
    },
    async policy({ context, url, write, read, until }) {
      const html = read("index.html");
      // This policy allows the import map and the client, but not the scripts of the dev host.
      const strict = html
        .replace(
          "<head>",
          `<head><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'nonce-map'">`,
        )
        .replace('type="importmap"', 'type="importmap" nonce="map"');
      write("index.html", strict);
      await until(({ generation }) => generation === 2);
      const tab = await context.newPage();
      await tab.goto(url);
      await status(tab, "Player 1");
      const page = await context.newPage();
      const wrong: string[] = [];
      await page.exposeFunction("wrongSeat", (text: string) => void wrong.push(text));
      await page.addInitScript(() => {
        if (parent !== window) return;
        setInterval(() => {
          for (const [index, node] of [...document.querySelectorAll("iframe")].entries()) {
            const text = node.contentDocument?.querySelector("#status")?.textContent ?? "";
            if (getComputedStyle(node).opacity === "0" || !/^Player \d/.test(text)) continue;
            if (!text.startsWith(`Player ${index + 1}`))
              (window as unknown as { wrongSeat(text: string): void }).wrongSeat(text);
          }
        }, 10);
      });
      await page.goto(`${url}simwren-dev/seats`);
      const note = page.locator("figure .note").filter({ hasText: "Content Security Policy" });
      await note.nth(1).waitFor();
      assert.deepEqual(
        await page.locator("iframe").evaluateAll(nodes => nodes.map(node => getComputedStyle(node).opacity)),
        ["0", "0"],
      );
      assert.deepEqual(wrong, []);
      // The refused frame leaves the room, so the other tab keeps its match.
      await status(tab, "Open a second tab");
      await tab.close();
      write("index.html", html);
      await Promise.all([shows(page, 0, "Player 1"), shows(page, 1, "Player 2")]);
      assert.equal(await note.count(), 0);
      assert.deepEqual(wrong, []);
    },
    async errors({ context, url, write, read, until }) {
      write(
        "client.ts",
        `${read("client.ts")}
if (parent === window) throw new Error("test lamp: tab");
addEventListener("keydown", () => { throw new Error("test lamp: frame"); });
`,
      );
      await until(({ generation }) => generation === 2);
      const tab = await context.newPage();
      await tab.goto(url);
      await tab.locator("[data-simwren-dev] .banner").filter({ hasText: "test lamp: tab" }).waitFor();
      await tab.close();
      const page = await context.newPage();
      await page.goto(`${url}simwren-dev/seats`);
      await Promise.all([shows(page, 0, "Player 1"), shows(page, 1, "Player 2")]);
      const banner = page.locator("[data-simwren-dev] .banner");
      assert.equal(await banner.isHidden(), true);
      for (const slot of [0, 1]) {
        await frame(page, slot).locator("h1").click();
        await page.keyboard.press("x");
        await banner.filter({ hasText: "test lamp: frame" }).waitFor();
      }
      // The same error in two frames counts once, and the next build clears it.
      assert.doesNotMatch(await banner.innerText(), /more error/);
      write("index.html", `${read("index.html")}<!-- edited -->`);
      await banner.waitFor({ state: "hidden" });
    },
  };
  const flags: Record<string, string[]> = {
    lag: ["--lag", "300", "--jitter", "100"],
    keep: ["--keep-match"],
    practice: ["--keep-match"],
    pages: ["--keep-match"],
  };
  const only = process.env.SIMWREN_SEAT_CHECK;
  requireName(only, Object.keys(checks));
  for (const [name, check] of Object.entries(checks)) {
    if (only && only !== name) continue;
    await withStarter(browser, flags[name] ?? [], check);
    console.log(`Passed on the seats page: ${name}.`);
  }
}

/** A check that does not exist must not pass. */
function requireName(name: string | undefined, names: string[]) {
  if (name && !names.includes(name)) throw new Error(`Unknown check: ${name}. Choose ${names.join(", ")}.`);
}

/** Each player sees only their own hand. The client sends the first card. */
const privateGame = {
  "game.ts": `import type { PrivateGame } from "simwren";
export interface State { hands: string[]; played: string[] }
export interface View { hand: string; played: string[] }
export const game: PrivateGame<State, "play", View> = {
  slots: 2,
  tickMs: 50,
  requireFullRoom: true,
  initial: () => ({ hands: ["heron", "otter"], played: [] }),
  accepts: (value): value is "play" => value === "play",
  legal: (state, slot) => !state.played.includes(state.hands[slot] ?? ""),
  view: ({ hands, played }, slot) => ({ hand: hands[slot] ?? "", played }),
  step: ({ hands, played }, inputs) => ({
    hands,
    played: [...played, ...hands.filter((_, slot) => inputs[slot])],
  }),
};
`,
  "simwren.ts": `import { defineProject } from "simwren/project";
import { game } from "./game.ts";
export default defineProject(game, {
  gameId: "hands",
  rulesRevision: "1",
  bots: [() => "play", () => "play"],
  maxTicks: 3,
  done: state => state.played.length === 2,
});
`,
  "client.ts": `import { connect } from "simwren/client";
import type { View } from "./game.ts";
const status = document.querySelector("#status")!;
const room = connect<View, "play">(({ slot, state }) => {
  status.textContent = "Player " + (slot + 1) + " · " + state.hand + " · played " + state.played.join(",");
}, () => {});
document.querySelector("#one")!.addEventListener("click", () => room.send("play"));
`,
  "index.html": `<script type="importmap">{"imports":{"simwren/client":"/simwren-client.js"}}</script>
<script type="module" src="/client.js"></script><p id="status"></p><button id="one">Play</button>`,
};

/** One page shows and plays every seat. */
export async function seatsPage(browser: Browser, screenshots?: string) {
  const frame = (page: Page, slot: number) => page.frameLocator(`iframe[name="simwren-seat-${slot}"]`);
  const shows = (page: Page, slot: number, text: string) =>
    frame(page, slot).locator("#status").filter({ hasText: text }).waitFor();
  const focused = (page: Page, slot: number) =>
    page.locator(`figure.focused iframe[name="simwren-seat-${slot}"]`).waitFor();
  const shoot = async (page: Page, name: string) => {
    if (screenshots) await page.screenshot({ path: join(screenshots, name) });
  };

  await withStarter(browser, [], async ({ context, url, write, read, until }) => {
    const page = await context.newPage();
    await page.goto(`${url}simwren-dev/seats`);
    const turns = () =>
      Promise.all([shows(page, 0, "Player 1 · Your turn"), shows(page, 1, "Player 2 · Rival")]);
    await turns();
    assert.equal(await page.locator("iframe").count(), 2);
    // One overlay for the whole page.
    await page.locator("[data-simwren-dev] .pill:not(.offline)").waitFor();
    assert.equal(await frame(page, 0).locator("[data-simwren-dev]").count(), 0);
    await shoot(page, "seats-desktop.png");

    // A click plays in one frame and a key plays in the other.
    await frame(page, 0).locator("#one").click();
    await focused(page, 0);
    await shows(page, 1, "Your turn");
    // Tab goes from the last control of the first frame into the second frame.
    while (await page.evaluate(() => document.activeElement?.getAttribute("name") === "simwren-seat-0"))
      await page.keyboard.press("Tab");
    await focused(page, 1);
    await page.keyboard.press("1");
    await shows(page, 0, "Your turn");
    await frame(page, 0).locator("#count").filter({ hasText: "9 lights" }).waitFor();
    await frame(page, 1).locator("#count").filter({ hasText: "9 lights" }).waitFor();
    assert.equal(await page.locator("figure.focused").count(), 1);

    // The layout changes without a reload, and each whole frame fits in the window.
    const check = async (width: number, height: number, size: string, columns: string) => {
      await page.setViewportSize({ width, height });
      await page.getByLabel("Frame size").selectOption(size);
      await page.getByLabel("Columns").selectOption(columns);
      await page.waitForFunction(
        ([wide, count]) => {
          const boxes = [...document.querySelectorAll("iframe")].map(node => node.getBoundingClientRect());
          const [a, b] = boxes;
          return (
            a &&
            b &&
            (a.top === b.top) === (count === "2") &&
            a.width / a.height > 1 === wide &&
            boxes.every(box => box.width <= innerWidth && box.height <= innerHeight) &&
            document.documentElement.scrollWidth <= innerWidth
          );
        },
        [size === "desktop", columns] as const,
      );
    };
    await check(844, 390, "desktop", "2");
    await check(390, 844, "desktop", "2");
    await check(390, 844, "phone", "1");
    await check(1280, 720, "phone", "2");
    await check(1280, 720, "desktop", "2");
    await frame(page, 1).locator("#count").filter({ hasText: "9 lights" }).waitFor();

    await page.getByRole("button", { name: "Restart match" }).click();
    await frame(page, 1).locator("#count").filter({ hasText: "11 lights" }).waitFor();
    await turns();

    // An edit reloads the frames. Each keeps its player.
    const client = read("client.ts");
    write("client.ts", `${client}\nthrow new Error("test lamp");\n`);
    const banner = page.locator("[data-simwren-dev] .banner");
    await banner.filter({ hasText: "test lamp" }).waitFor();
    assert.match(await banner.innerText(), /Page error\s+dist\/client\.js:\d+:\d+/);
    write("client.ts", client);
    await banner.waitFor({ state: "hidden" });
    await turns();

    // Another tab gets no seat of the page. It takes the first seat when the page is gone.
    const tab = await context.newPage();
    await tab.goto(url);
    await status(tab, "Room full");
    const second = await context.newPage();
    await second.goto(`${url}simwren-dev/seats`);
    const full = second.getByText("Room full: close the other tab, then restart the match.");
    await full.nth(1).waitFor();
    await page.close();
    // The host can see the closed page a little later.
    for (const deadline = Date.now() + 20000; ; ) {
      await tab.reload();
      const text = await tab.locator("#status:not(:text('Joining'))").innerText();
      if (text.startsWith("Player 1")) break;
      assert(Date.now() < deadline, text);
    }
    await second.getByRole("button", { name: "Restart match" }).click();
    await shows(second, 1, "Player 2 · Rival");
    await full.waitFor();
    await tab.locator("[data-simwren-dev] .pill").click();
    assert.equal(
      await tab.getByRole("link", { name: "Show every seat" }).getAttribute("href"),
      "/simwren-dev/seats",
    );
    await tab.close();
    const note = second.locator("figure .note").first();
    // The host can see the closed tab a little later.
    for (const deadline = Date.now() + 20000; await note.innerText(); await second.waitForTimeout(100)) {
      assert(Date.now() < deadline, await note.innerText());
      if ((await note.innerText()).startsWith("Room full"))
        await second.getByRole("button", { name: "Restart match" }).click();
    }
    await shows(second, 0, "Player 1 · Your turn");
    assert.equal(await full.count(), 0);

    // An edit changes the number of slots. The page adds and removes frames.
    const project = read("simwren.ts");
    for (const slots of [3, 1, 9]) {
      const edited = project.replace("{ ...game, initial", `{ ...game, slots: ${slots}, initial`);
      assert.notEqual(edited, project);
      write("simwren.ts", edited);
      await until(({ slots: count, building }) => count === slots && !building);
      const count = Math.min(slots, 8);
      await second.waitForFunction(n => document.querySelectorAll("iframe").length === n, count);
      for (let slot = 0; slot < count; slot++) await shows(second, slot, `Player ${slot + 1}`);
    }
    await second.getByText("This page shows the first 8 of 9 seats.").waitFor();
    await second.close();

    const phone = await context.newPage();
    write("simwren.ts", project);
    await until(({ slots, building }) => slots === 2 && !building);
    await phone.setViewportSize({ width: 390, height: 844 });
    // This browser blocks site data.
    await phone.addInitScript(() =>
      Object.defineProperty(window, "sessionStorage", {
        get() {
          throw new DOMException("Access is denied.", "SecurityError");
        },
      }),
    );
    await phone.goto(`${url}simwren-dev/seats`);
    await Promise.all([shows(phone, 0, "Your turn"), shows(phone, 1, "Rival")]);
    assert.equal(await phone.getByLabel("Frame size").inputValue(), "phone");
    await shoot(phone, "seats-phone.png");
  });

  // Each frame has only the view of its player. The frames take both seats from the bots.
  await withStarter(browser, ["--bots"], async ({ context, url, write, until }) => {
    for (const [name, text] of Object.entries(privateGame)) write(name, text);
    await until(({ generation, building, build }) => generation > 1 && !building && build.ok);
    const page = await context.newPage();
    const frames: string[][] = [[], []];
    page.on("websocket", socket =>
      socket.on("framereceived", ({ payload }) => {
        const slot = /simwren-tab=simwren-seat-(\d)-\w+$/.exec(socket.url())?.[1];
        if (slot) frames[Number(slot)]?.push(String(payload));
      }),
    );
    await page.goto(`${url}simwren-dev/seats`);
    await Promise.all([shows(page, 0, "Player 1 · heron"), shows(page, 1, "Player 2 · otter")]);
    await frame(page, 1).locator("#one").click();
    await shows(page, 0, "played otter");
    for (const [slot, hand] of ["heron", "otter"].entries()) {
      assert(frames[slot]?.length);
      for (const text of frames[slot] ?? []) assert.equal(JSON.parse(text).state.hand, hand);
    }
  });
}

if (import.meta.main) {
  const checks: Record<string, () => Promise<void>> = {
    memory: () => seatMemory(browser),
    failures: () => seatFailures(browser),
    page: () => seatsPage(browser, process.env.SIMWREN_SCREENSHOTS),
  };
  // Name one check to run it alone. SIMWREN_SEAT_CHECK names one part of failures.
  const only = process.argv[2];
  requireName(only, Object.keys(checks));
  const browser = await launchChrome();
  try {
    for (const [name, check] of Object.entries(checks)) {
      if (only && only !== name) continue;
      await check();
      console.log(`Passed: ${name}.`);
    }
  } finally {
    await browser.close();
  }
}
