import assert from "node:assert/strict";
import { once } from "node:events";
import type { Browser, Page } from "playwright-core";
import { game, initial, type State } from "../examples/burrowbound/game.ts";
import { createBurrowboundHost } from "../examples/burrowbound/serve.ts";

type Frame = { state: State; tick: number; connected: boolean[] };

// One room without inner walls, so a walk has ten free tiles. The partner stands in the middle, because of the tether.
const field = (): State => {
  const start = initial(1);
  return {
    ...start,
    players: [
      { x: 8, y: 4, hp: 3 },
      { x: 8, y: 5, hp: 3 },
    ],
    walls: start.walls.filter(({ x, y }) => x === 0 || x === 16 || y === 0 || y === 10),
    secret: null,
    plates: [
      { x: 1, y: 1 },
      { x: 1, y: 9 },
    ],
    traps: [],
    enemies: [],
    treasure: [],
  };
};

async function room(browser: Browser, start: State, play: (room: Room) => Promise<void>) {
  const { server, sockets } = createBurrowboundHost({ ...game, initial: () => structuredClone(start) });
  const pages: Page[] = [];
  const errors: string[] = [];
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const url = "http://127.0.0.1:" + address.port;
    async function seat(slot: number) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      pages.push(page);
      page.on("pageerror", error => errors.push(error.message));
      let frame: Frame | undefined;
      let sent = 0;
      page.on("websocket", socket => {
        socket.on("framereceived", ({ payload }) => {
          frame = JSON.parse(String(payload));
        });
        socket.on("framesent", () => sent++);
      });
      async function until(ready: (frame: Frame) => boolean, reason: string) {
        for (const limit = Date.now() + 15_000; !frame || !ready(frame); ) {
          assert(Date.now() < limit, reason);
          await page.waitForTimeout(15);
        }
        return frame;
      }
      const me = () => {
        const player = frame?.state.players[slot];
        assert(player);
        return player;
      };
      const ticks = async (count: number) => {
        const from = frame?.tick ?? 0;
        await until(({ tick }) => tick >= from + count, "the clock stopped");
      };
      await page.goto(url);
      await until(() => true, "no snapshot");
      return {
        page,
        until,
        me,
        ticks,
        frame: () => frame,
        sent: () => sent,
        reach: (ready: (player: State["players"][number]) => boolean) =>
          until(() => ready(me()), "the walk stopped early"),
        /** Wait for the steps on their way, then check that the player stands still. */
        async rest() {
          await ticks(2);
          const { x, y } = me();
          await ticks(4);
          assert.deepEqual([me().x, me().y], [x, y], "the player still walks");
          return x;
        },
      };
    }
    const fox = await seat(0);
    const hare = await seat(1);
    await fox.until(({ connected }) => connected.every(Boolean), "no partner");
    await play({ fox, hare, sockets });
    assert.deepEqual(errors, []);
  } finally {
    for (const page of pages) await page.close();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}
type Seat = {
  page: Page;
  until(ready: (frame: Frame) => boolean, reason: string): Promise<Frame>;
  me(): State["players"][number];
  ticks(count: number): Promise<void>;
  frame(): Frame | undefined;
  sent(): number;
  reach(ready: (player: State["players"][number]) => boolean): Promise<Frame>;
  rest(): Promise<number>;
};
type Room = { fox: Seat; hare: Seat; sockets: ReturnType<typeof createBurrowboundHost>["sockets"] };

async function keys({ fox }: Room) {
  const { page, me, reach, rest } = fox;
  await page.keyboard.press("ArrowRight");
  assert.equal(await rest(), 9);
  await page.keyboard.down("d");
  await reach(({ x }) => x >= 12);
  await page.keyboard.up("d");
  await rest();
  // A hold sends at most one command per tick.
  await page.keyboard.down("ArrowLeft");
  const sent = fox.sent();
  const tick = fox.frame()?.tick ?? 0;
  await reach(({ x }) => x <= 7);
  assert(fox.sent() - sent <= (fox.frame()?.tick ?? 0) - tick + 1);
  await page.keyboard.up("ArrowLeft");
  const far = await rest();

  // A held Enter on a focused button moves one tile. Playwright repeats a key that is already down.
  await page.locator('[data-action="right"]').focus();
  for (let i = 0; i < 8; i++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await reach(({ x }) => x === far + 1);
  assert.equal(await rest(), far + 1);
  await page.keyboard.press("ArrowLeft");
  await reach(({ x }) => x === far);

  // Six presses in one tick give six tiles.
  await page.evaluate(() => {
    for (let i = 0; i < 6; i++)
      for (const type of ["keydown", "keyup"])
        document.body.dispatchEvent(
          new KeyboardEvent(type, { key: "d", code: "KeyD", bubbles: true, cancelable: true }),
        );
  });
  await reach(({ x }) => x === far + 6);
  assert.equal(await rest(), far + 6);

  // The latest direction wins. The other one resumes on release.
  await page.keyboard.down("ArrowLeft");
  await reach(({ x }) => x <= far + 4);
  await page.keyboard.down("w");
  await reach(({ y }) => y <= 2);
  const { x } = me();
  await reach(({ y }) => y === 1);
  // The wall does not send the player back to the first direction.
  await fox.ticks(3);
  assert.equal(me().x, x);
  await page.keyboard.up("w");
  await reach(player => player.x < x);
  await page.keyboard.up("ArrowLeft");
  assert.equal(me().y, 1);
}

/** Put a finger on a button. The result lifts it. */
async function touch(page: Page, name: string) {
  const box = await page.getByRole("button", { name }).boundingBox();
  assert(box);
  const devtools = await page.context().newCDPSession(page);
  const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
  await devtools.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints });
  return () => devtools.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function buttons({ hare }: Room) {
  const { page, reach, rest } = hare;
  const right = page.getByRole("button", { name: "Right" });
  const left = page.getByRole("button", { name: "Left" });
  await right.tap();
  assert.equal(await rest(), 9);
  // A click without a pointer comes from assistive technology.
  await right.evaluate((button: HTMLButtonElement) => button.click());
  assert.equal(await rest(), 10);
  await left.focus();
  await page.keyboard.press("Enter");
  assert.equal(await rest(), 9);

  const lift = await touch(page, "Left");
  await reach(({ x }) => x <= 6);
  await lift();
  const far = await rest();
  await right.hover();
  await page.mouse.down();
  await reach(({ x }) => x >= far + 3);
  await page.mouse.up();
  await rest();
}

/** The players glide between tiles. Reduced motion shows whole tiles, and a draw failure stops the loop. */
async function pictures({ fox }: Room) {
  const { page, reach, rest } = fox;
  // Only the arrow above the local player has this color. Its first row starts 4 units left of the tile center.
  const columns = () =>
    page.evaluate(() =>
      (window as unknown as { columns: number[] }).columns.splice(0).map(x => (x - 8) / 24),
    );
  await page.evaluate(() => {
    const log: number[] = [];
    Object.assign(window, { columns: log });
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, width, height) {
      if (this.fillStyle === "#fff3ac" && width === 9) log.push(x);
      fill.call(this, x, y, width, height);
    };
  });
  const walk = async (key: string, ready: (x: number) => boolean) => {
    await page.keyboard.down(key);
    await reach(({ x }) => ready(x));
    await page.keyboard.up(key);
    const x = await rest();
    await page.waitForFunction(
      x => (window as unknown as { columns: number[] }).columns.at(-1) === x * 24 + 8,
      x,
    );
    return columns();
  };
  await page.waitForFunction(() => (window as unknown as { columns: number[] }).columns.length > 0);
  await columns();
  const glided = await walk("ArrowRight", x => x >= 12);
  assert(glided.filter(x => !Number.isInteger(x)).length > 4, `drawn columns ${glided}`);
  assert(glided.every((x, i) => x >= (glided[i - 1] ?? 8)));
  await page.emulateMedia({ reducedMotion: "reduce" });
  const stepped = await walk("ArrowLeft", x => x <= 9);
  assert(stepped.length && stepped.every(Number.isInteger), `reduced motion draws columns ${stepped}`);

  // The page draws the tether before the arrow, so count the failed pictures here.
  await page.evaluate(() => {
    Object.assign(window, { failures: 0 });
    CanvasRenderingContext2D.prototype.setLineDash = () => {
      (window as unknown as { failures: number }).failures++;
      throw new Error("draw failed");
    };
  });
  const failure = page.getByText("Cannot draw the game. Reload to try again.");
  await failure.waitFor();
  // Later snapshots keep the message and draw nothing. The game still takes moves.
  await fox.ticks(3);
  assert(await failure.isVisible());
  assert.equal(await page.evaluate(() => (window as unknown as { failures: number }).failures), 1);
  const { x } = fox.me();
  await page.keyboard.press("ArrowRight");
  await reach(player => player.x === x + 1);
}

/** Each interruption ends the walk while the key stays down. A new press walks again. */
async function interruptions({ fox }: Room) {
  const { page, reach, rest } = fox;
  const guide = page.getByRole("button", { name: "Field guide" });
  const show = (state: string) =>
    page.evaluate(value => {
      Object.defineProperty(document, "visibilityState", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  const cases: [key: string, stop: () => Promise<unknown>, resume?: () => Promise<unknown>][] = [
    ["ArrowRight", () => page.evaluate(() => window.dispatchEvent(new Event("blur")))],
    ["ArrowLeft", () => show("hidden"), () => show("visible")],
    ["ArrowRight", () => guide.click(), () => page.getByText("Back to game").click()],
  ];
  for (const [key, stop, resume] of cases) {
    const from = await rest();
    await page.keyboard.down(key);
    await reach(({ x }) => Math.abs(x - from) >= 2);
    await stop();
    const x = await rest();
    if (resume) {
      await resume();
      assert.equal(await rest(), x);
    }
    await page.keyboard.up(key);
  }
  await guide.click();
  const x = await rest();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await rest(), x);
}

/** A held walk waits beside a bat. Act clears the bat and the walk goes on. */
async function bat({ fox }: Room) {
  await fox.page.keyboard.down("ArrowRight");
  await fox.reach(({ x }) => x === 10);
  await fox.ticks(5);
  // The bat bites every eighth tick. A walk into it costs a heart in each tick.
  assert(fox.me().hp >= 2);
  assert.equal(fox.me().x, 10);
  await fox.page.keyboard.press("Space");
  await fox.reach(({ x }) => x >= 12);
  assert.equal(fox.frame()?.state.enemies.length, 0);
  await fox.page.keyboard.up("ArrowRight");
}

async function newFloor({ fox }: Room) {
  await fox.page.keyboard.down("ArrowRight");
  await fox.until(({ state }) => state.floor === 2, "no new floor");
  assert.equal(await fox.rest(), 2);
}

async function newExpedition({ fox, hare }: Room) {
  await fox.page.keyboard.down("ArrowRight");
  await fox.until(({ state }) => state.outcome === "won", "no escape");
  await hare.page.getByRole("button", { name: "New expedition" }).click();
  await fox.until(({ state }) => state.outcome === null, "no new expedition");
  assert.equal(await fox.rest(), 2);
}

const alone = "You are down. Your friend can revive you with Act.";

/** Wait for the goal text, then check which game buttons are off and that the goal describes those. */
async function controls({ page }: Seat, goal: string, off: string[]) {
  await page.getByText(goal, { exact: true }).waitFor();
  const buttons = await page
    .locator("[data-action], #restart")
    .evaluateAll(all =>
      (all as HTMLButtonElement[]).map(button => [
        button.dataset.action ?? button.id,
        button.disabled,
        button.getAttribute("aria-describedby"),
      ]),
    );
  const names = ["restart", "left", "up", "down", "right", "act"];
  assert.deepEqual(
    buttons,
    names.map(name => [name, off.includes(name), off.includes(name) ? "goal" : null]),
  );
}
const actions = ["left", "up", "down", "right", "act"];

/** Input from a fallen player does nothing, also after the revival. Then a new press moves one tile. */
async function revival({ fox, hare }: Room) {
  const { page, rest } = fox;
  await controls(fox, alone, actions);
  await controls(hare, "Fox is down. Move beside them and use Act.", []);
  // On this screen the arrow keys and Space can scroll the page.
  await page.setViewportSize({ width: 1366, height: 650 });
  assert(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight));
  const sent = fox.sent();
  for (const key of ["ArrowDown", "Space", "ArrowRight"]) await page.keyboard.press(key);
  await fox.ticks(3);
  assert.equal(await page.evaluate(() => scrollY), 0);
  const sound = page.locator("#sound");
  await sound.focus();
  await page.keyboard.press("ArrowDown");
  await fox.ticks(3);
  assert.equal(await page.evaluate(() => scrollY), 0);
  await sound.focus();
  await page.keyboard.press("Space");
  await page.getByText("Sound on").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });

  await page.keyboard.down("ArrowRight");
  const lift = await touch(page, "Left");
  await fox.ticks(3);
  assert.equal(fox.sent(), sent);
  await hare.page.keyboard.press("Space");
  await fox.until(() => fox.me().hp === 2, "no revival");
  await controls(fox, "Stand on both blue diamonds together to open the gate.", []);
  assert.equal(await rest(), 8);
  await page.keyboard.up("ArrowRight");
  await lift();
  assert.equal(await rest(), 8);
  await page.keyboard.press("ArrowRight");
  assert.equal(await rest(), 9);
  await page.getByRole("button", { name: "Right" }).tap();
  assert.equal(await rest(), 10);
}

/** A hold that starts before the fall ends there. It may stop before or after the revival. */
const fall = (input: "key" | "touch" | "mouse", late: boolean) =>
  async function fall({ fox, hare }: Room) {
    const { page } = fox;
    const right = page.getByRole("button", { name: "Right" });
    const press = async () => {
      if (input === "touch") return touch(page, "Right");
      if (input === "key") {
        await page.keyboard.down("ArrowRight");
        return () => page.keyboard.up("ArrowRight");
      }
      await right.hover();
      await page.mouse.down();
      return () => page.mouse.up();
    };
    const release = await press();
    await fox.until(() => fox.me().hp === 0, "no fall");
    await controls(fox, alone, actions);
    if (!late) await release();
    await hare.page.keyboard.press("Space");
    await fox.until(() => fox.me().hp === 2, "no revival");
    await right.and(page.locator(":enabled")).waitFor();
    assert.equal(await fox.rest(), 9);
    // A finger works while the old key is still down.
    if (late && input === "key") {
      const lift = await touch(page, "Right");
      await fox.reach(({ x }) => x >= 11);
      await lift();
      await fox.rest();
      await release();
      return;
    }
    if (late) await release();
    assert.equal(await fox.rest(), 9);
    // The mouse stays on the button, so no movement can end an old hold.
    if (input === "mouse") await page.mouse.down();
    const again = input === "mouse" ? () => page.mouse.up() : await press();
    await fox.reach(({ x }) => x >= 12);
    await again();
    await fox.rest();
  };

/** A press on Act from before the revival does not act when it ends. The next one does. */
const oldAct = (input: "touch" | "mouse") =>
  async function oldAct({ fox, hare }: Room) {
    const { page } = fox;
    const act = page.getByRole("button", { name: "Act" });
    let lift: () => Promise<unknown> = () => page.mouse.up();
    if (input === "touch") lift = await touch(page, "Act");
    else {
      await act.hover();
      await page.mouse.down();
    }
    await page.keyboard.press("ArrowRight");
    await controls(fox, alone, actions);
    await hare.page.keyboard.press("Space");
    await act.and(page.locator(":enabled")).waitFor();
    const sent = fox.sent();
    await lift();
    await fox.ticks(3);
    assert.equal(fox.sent(), sent);
    await act.tap();
    await fox.ticks(3);
    assert.equal(fox.sent(), sent + 1);
  };

/** The first upgrade revives from two steps. A lost connection also turns off the restart button. */
async function upgraded({ fox, hare, sockets }: Room) {
  await controls(fox, "Hare is down. Move within two steps and use Act.", []);
  await controls(hare, alone, actions);
  for (const socket of sockets.clients) socket.terminate();
  await controls(hare, "Connection lost. Reload to rejoin.", ["restart", ...actions]);
  // The first page to come back takes the seat of Fox.
  await fox.page.reload();
  await fox.page.getByText(/second tab/).waitFor();
  await hare.page.reload();
  await controls(hare, alone, actions);
  await fox.page.keyboard.press("Space");
  await hare.until(() => hare.me().hp === 2, "no revival from two steps");
}

/** The end screen keeps every button on, also for a player who was down. */
async function defeat({ fox, hare }: Room) {
  await controls(fox, alone, actions);
  await hare.page.keyboard.press("ArrowRight");
  await controls(fox, "Expedition lost. Choose New expedition to play again.", []);
  await fox.page.getByRole("button", { name: "New expedition" }).click();
  await controls(fox, "Stand on both blue diamonds together to open the gate.", []);
}

async function disconnects({ fox, hare, sockets }: Room) {
  const { page } = fox;
  await page.keyboard.down("ArrowRight");
  await fox.reach(({ x }) => x >= 10);
  // The room starts again when the partner leaves and when a new one joins.
  await hare.page.reload();
  await fox.until(({ connected, tick }) => connected.every(Boolean) && tick >= 1, "no partner");
  assert.equal(await fox.rest(), 8);
  await page.keyboard.up("ArrowRight");

  await page.keyboard.down("ArrowRight");
  await fox.reach(({ x }) => x >= 10);
  for (const socket of sockets.clients) socket.terminate();
  await page.getByText("Connection lost. Reload to rejoin.").waitFor();
  const sent = fox.sent();
  const devtools = await page.context().newCDPSession(page);
  const { nodes } = await devtools.send("Accessibility.getFullAXTree");
  for (const name of ["Left", "Up", "Down", "Right", "Act"]) {
    const button = nodes.find(node => node.role?.value === "button" && node.name?.value === name);
    assert.equal(button?.properties?.find(property => property.name === "disabled")?.value.value, true, name);
    assert.equal(button?.description?.value, "Connection lost. Reload to rejoin.", name);
  }
  assert(await page.locator("#restart").isDisabled());
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Space");
  assert.equal(fox.sent(), sent);

  // The key is still down after both pages connect again.
  await page.reload();
  await hare.page.reload();
  await fox.until(({ connected, tick }) => connected.every(Boolean) && tick >= 1, "no new match");
  await page.keyboard.down("ArrowRight");
  assert.equal(await fox.rest(), 8);
}

/** Walk in Burrowbound with keys and buttons, and check each event that ends a walk. */
export async function burrowboundWalk(browser: Browser) {
  const start = field();
  const beside = (hp: number) => [
    { x: 11, y: 5, hp },
    { x: 14, y: 5, hp },
  ];
  const [fox, hare] = start.players as [State["players"][number], State["players"][number]];
  const falling = {
    ...start,
    players: [
      { ...fox, hp: 1 },
      { ...hare, x: 9 },
    ],
    traps: [{ x: 9, y: 4 }],
  };
  const rooms: [State, (room: Room) => Promise<void>][] = [
    [start, keys],
    [start, buttons],
    [start, pictures],
    [start, interruptions],
    [{ ...start, enemies: [{ x: 11, y: 4 }] }, bat],
    [{ ...start, players: beside(3), open: true }, newFloor],
    [{ ...start, players: beside(3), open: true, floor: 5 }, newExpedition],
    [{ ...start, players: [{ ...fox, hp: 0 }, hare] }, revival],
    [falling, fall("key", true)],
    [falling, fall("touch", false)],
    [falling, fall("touch", true)],
    [falling, fall("mouse", false)],
    [falling, oldAct("touch")],
    [falling, oldAct("mouse")],
    [{ ...start, rank: 1, players: [fox, { ...hare, y: 6, hp: 0 }] }, upgraded],
    [
      {
        ...start,
        players: [
          { ...fox, hp: 0 },
          { ...hare, hp: 1 },
        ],
        traps: [{ x: 9, y: 5 }],
      },
      defeat,
    ],
    [start, disconnects],
  ];
  // Two rooms at a time keep the ticks regular on a busy computer.
  const next = rooms.values();
  await Promise.all(
    [1, 2].map(async () => {
      for (const [state, play] of next) await room(browser, state, play);
    }),
  );
}
