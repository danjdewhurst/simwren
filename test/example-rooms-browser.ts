import assert from "node:assert/strict";
import { once } from "node:events";
import type { Browser, Page } from "playwright-core";
import { createBurrowRooms } from "../examples/burrow/serve.ts";
import type { Burrow } from "../examples/burrow/game.ts";
import { createBurrowboundRooms } from "../examples/burrowbound/serve.ts";
import type { State as Expedition } from "../examples/burrowbound/game.ts";
import { createCastleRooms } from "../examples/castle-crash/serve.ts";
import type { Packet } from "../examples/castle-crash/shared.ts";
import { createValleyRooms } from "../examples/echo-valley/serve.ts";
import type { State as Valley } from "../examples/echo-valley/game.ts";
import { createHarbourRooms } from "../examples/harbour/serve.ts";
import type { State as Harbour } from "../examples/harbour/game.ts";
import { createLeapRooms } from "../examples/lantern-leap/serve.ts";
import type { State as Leap } from "../examples/lantern-leap/game.ts";
import { createYardRooms } from "../examples/lantern-yard/serve.ts";
import type { View as Yard } from "../examples/lantern-yard/game.ts";
import { createThornwallRooms } from "../examples/thornwall/serve.ts";
import type { State as Garden } from "../examples/thornwall/game.ts";
import { createWildwoodRooms } from "../examples/wildwood/serve.ts";
import type { State as Forest } from "../examples/wildwood/game.ts";
import type { createRoomHost } from "../src/server/host.ts";
import type { RoomSnapshot } from "../src/room.ts";
import { chosenParts, launchChrome } from "./chrome.ts";
import { recordTones, tones } from "./tone-browser.ts";

type Host = Pick<ReturnType<typeof createRoomHost>, "server" | "sockets" | "rooms">;
const lobby = (page: Page) => page.locator("dialog[aria-labelledby=title]");
const roomButton = (page: Page) => page.getByRole("button", { name: "Room options" });

/** Follow the snapshots of one page across reloads and reconnects. */
function follow(page: Page) {
  let latest: RoomSnapshot<unknown> | undefined;
  const checks = new Set<() => void>();
  page.on("websocket", socket =>
    socket.on("framereceived", ({ payload }) => {
      const frame = JSON.parse(String(payload));
      if (frame.type !== "snapshot") return;
      latest = frame;
      for (const check of checks) check();
    }),
  );
  return {
    page,
    get frame() {
      assert(latest, "No snapshot yet");
      return latest;
    },
    /** Test every snapshot from now on, because a jump can end before the page draws it. */
    until(label: string, ready: (frame: RoomSnapshot<unknown>) => boolean) {
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error(`No snapshot shows: ${label}`)), 20_000);
        const check = () => {
          if (latest && ready(latest)) finish();
        };
        function finish(error?: Error) {
          clearTimeout(timer);
          checks.delete(check);
          if (error) reject(error);
          else resolve();
        }
        checks.add(check);
      });
    },
  };
}
type Player = ReturnType<typeof follow>;

type Ready = (frame: RoomSnapshot<unknown>) => boolean;
type Position = { x: number; y?: number; z?: number };
type At = (frame: RoomSnapshot<unknown>) => Position;

const mine = <T>(list: readonly T[], { slot }: RoomSnapshot<unknown>) => {
  const item = list[slot];
  assert(item !== undefined);
  return item;
};

async function result(player: Player, label: string, input: () => Promise<unknown>, ready: Ready) {
  // The room must see the result of one input. A second try would hide a lost command.
  await Promise.all([player.until(label, ready), input()]);
}

/** Hold a key or a button until a snapshot shows the result, then let go. */
async function hold(player: Player, key: string, selector: string, ready: Ready) {
  const { page } = player;
  const label = `hold ${selector}`;
  if (player.frame.slot === 0) {
    await result(player, label, () => page.keyboard.down(key), ready);
    await page.keyboard.up(key);
    return;
  }
  const button = await page.locator(selector).boundingBox();
  assert(button);
  const touch = await page.context().newCDPSession(page);
  const touchPoints = [{ x: button.x + button.width / 2, y: button.y + button.height / 2 }];
  const press = () => touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints });
  await result(player, label, press, ready);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await touch.detach();
}

/** Walk there and back until this player moves each time. */
async function walk(player: Player, keys: [there: string, back: string], buttons: [string, string], at: At) {
  for (const index of [0, 1] as const) {
    const start = at(player.frame);
    await hold(
      player,
      keys[index],
      buttons[index],
      frame => at(frame).x !== start.x || at(frame).z !== start.z,
    );
  }
}

async function jump(player: Player, height: (frame: RoomSnapshot<unknown>) => number) {
  const { page, frame } = player;
  const ground = height(frame);
  const press = () =>
    frame.slot === 0 ? page.keyboard.press("Space") : page.locator('[data-key="jump"]').tap();
  await result(player, "jump", press, next => height(next) > ground + 0.5);
  // A player can land on a ball or a crate. At the top of the jump the height can stay the same for one tick.
  let before = Number.NaN;
  let still = 0;
  await player.until("land", next => {
    const now = height(next);
    still = Math.abs(now - before) < 0.001 ? still + 1 : 0;
    before = now;
    return still === 3;
  });
}

type Game = {
  name: string;
  create: () => Host;
  /** One action by this player. It fails unless the room accepts the first press. */
  act: (player: Player) => Promise<void>;
  /** The button of a sound that must continue in the next room and after a reconnect. */
  sound?: string;
  /** The parts that show the name of the rival, and those that must not cover each other. */
  named?: { shows: string; apart: string };
};

// The host and its table entry pair the snapshot types.
const games: Game[] = [
  {
    name: "Thornwall",
    create: createThornwallRooms,
    async act(player) {
      const { page, frame } = player;
      const canvas = page.locator("canvas");
      const thorns = (next: RoomSnapshot<unknown>) =>
        (next.state as Garden).thorns.filter(thorn => thorn.owner === next.slot).length;
      const count = thorns(frame);
      const plant = async () => {
        if (frame.slot === 0) {
          // Each check moves the marker one tile and plants there. A thorn costs 10 of the coins.
          await canvas.focus();
          await page.keyboard.press("ArrowRight");
          return page.keyboard.press("Enter");
        }
        const box = await canvas.boundingBox();
        assert(box);
        await canvas.tap({ position: { x: (box.width * 6.5) / 15, y: (box.height * 1.5) / 9 } });
      };
      await result(player, "plant or dig up", plant, next => thorns(next) !== count);
    },
  },
  {
    name: "Burrow Run",
    create: createBurrowRooms,
    named: { shows: "#scores li:first-child", apart: "#scene, #scores, #status, canvas, nav" },
    act: player =>
      walk(
        player,
        ["ArrowRight", "ArrowLeft"],
        ['[data-move="left"]', '[data-move="right"]'],
        frame =>
          (frame.state as Burrow).world.entities.find(({ id }) => id === `player-${frame.slot}`) as Position,
      ),
  },
  {
    name: "Burrowbound",
    create: createBurrowboundRooms,
    sound: "#sound",
    act: player =>
      walk(player, ["d", "a"], ['[data-action="right"]', '[data-action="left"]'], frame =>
        mine((frame.state as Expedition).players, frame),
      ),
  },
  {
    name: "Castle Crash",
    create: createCastleRooms,
    named: { shows: "#red", apart: ".team > *, #status, nav" },
    async act(player) {
      const { page } = player;
      await page.locator("#fire:enabled").waitFor({ timeout: 20_000 });
      // The weakest shot falls into the sea, so no round ends here.
      await page.locator("#power").fill("0");
      const { turn } = player.frame.state as Packet;
      const fire = () =>
        player.frame.slot === 0 ? page.locator("#fire").press("Enter") : page.locator("#fire").tap();
      await result(player, "shot", fire, next => (next.state as Packet).turn === turn + 1);
    },
  },
  {
    name: "Echo Valley",
    create: createValleyRooms,
    act: player =>
      walk(player, ["d", "a"], ['[data-key="left"]', '[data-key="right"]'], frame =>
        mine((frame.state as Valley).players, frame),
      ),
  },
  {
    name: "Wildwood",
    create: createWildwoodRooms,
    act: player => jump(player, frame => mine((frame.state as Forest).players, frame).y),
  },
  {
    name: "Harbour Run",
    create: createHarbourRooms,
    named: { shows: "#scores p:first-child span", apart: "header > div, #replay, nav button" },
    async act(player) {
      // A boat glides on without a command, so look for more speed and not for a new place.
      const speed = (frame: RoomSnapshot<unknown>) => mine((frame.state as Harbour).boats, frame).speed;
      const before = speed(player.frame);
      await hold(player, "w", "#up", frame => speed(frame) > before + 0.5);
    },
  },
  {
    name: "Lantern Leap",
    create: createLeapRooms,
    act: player =>
      walk(player, ["d", "a"], ["#right", "#left"], frame => mine((frame.state as Leap).players, frame)),
  },
  {
    name: "Lantern Yard",
    create: createYardRooms,
    named: { shows: "#coral", apart: "header > div, #replay, #camera, nav button" },
    async act(player) {
      if ((player.frame.state as Yard).startIn)
        await player.until("start", frame => !(frame.state as Yard).startIn);
      await jump(player, frame => mine((frame.state as Yard).players, frame).y);
      const { page, frame } = player;
      const balls = (frame.state as Yard).balls.length;
      const press = () =>
        frame.slot === 0 ? page.keyboard.press("f") : page.locator('[data-key="throw"]').tap();
      await result(player, "throw", press, next => (next.state as Yard).balls.length === balls + 1);
    },
  },
];

/** The room button must leave every control of the game free. `more` selects other parts that must stay free. */
export async function checkRoomButton(
  page: Page,
  name: string,
  sizes = [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ],
  more = "",
) {
  const before = page.viewportSize();
  assert(before);
  for (const { width, height } of sizes) {
    await page.setViewportSize({ width, height });
    const room = await roomButton(page).boundingBox();
    assert(room && room.width >= 44 && room.height >= 44);
    assert(room.x >= 0 && room.y >= 0 && room.x + room.width <= width && room.y + room.height <= height);
    const covered = await page
      .locator(
        `button:visible, input:visible, select:visible, summary:visible, canvas[tabindex='0']:visible${more}`,
      )
      .evaluateAll(
        (nodes, box) =>
          nodes
            .filter(node => !(node.getRootNode() instanceof ShadowRoot))
            .filter(node => {
              const { left, right, top, bottom } = node.getBoundingClientRect();
              return left < box.x + box.width && right > box.x && top < box.y + box.height && bottom > box.y;
            })
            .map(node => node.getAttribute("aria-label") ?? (node.textContent || node.tagName)),
        room,
      );
    assert.deepEqual(covered, [], `${name}: the room button covers a control at ${width}×${height}`);
  }
  await page.setViewportSize(before);
}

const longName = "W".repeat(20);
const hebrewName = "דנה";

/** Each player sees the name of the rival. A long one must not push a part out of its place. */
async function checkNames(
  [a, b]: [Player, Player],
  name: string,
  { shows, apart }: NonNullable<Game["named"]>,
) {
  const text = (value: string | null) => value?.replace(/[\u2068\u2069]/g, "");
  await b.page.locator(shows).filter({ hasText: longName }).waitFor();
  await a.page.getByText(hebrewName).first().waitFor();
  assert(!text(await a.page.locator(shows).textContent())?.includes(longName), `${name}: the own line`);
  const before = b.page.viewportSize();
  assert(before);
  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [1280, 720],
  ] as const) {
    await b.page.setViewportSize({ width, height });
    const found = await b.page.evaluate(apart => {
      const boxes = [...document.querySelectorAll<HTMLElement>(apart)]
        .filter(node => node.checkVisibility())
        .map(node => ({
          label: node.id || node.className || node.tagName,
          box: node.getBoundingClientRect(),
          node,
        }));
      const hits = boxes.flatMap(({ label, box }, i) =>
        boxes
          .slice(i + 1)
          .filter(
            ({ box: other }) =>
              box.left < other.right - 1 &&
              other.left < box.right - 1 &&
              box.top < other.bottom - 1 &&
              other.top < box.bottom - 1,
          )
          .map(other => `${label} covers ${other.label}`),
      );
      const wide = boxes
        .filter(
          ({ node, box }) =>
            node.scrollWidth > node.clientWidth + 1 || box.left < 0 || box.right > innerWidth,
        )
        .map(({ label }) => label);
      return { hits, wide, page: document.documentElement.scrollWidth <= innerWidth };
    }, apart);
    assert.deepEqual(found, { hits: [], wide: [], page: true }, `${name}: names at ${width}×${height}`);
  }
  await b.page.setViewportSize(before);
}

async function start([a, b]: [Player, Player]) {
  await a.page.getByRole("button", { name: "Create room" }).click();
  const code = await a.page.getByRole("textbox", { name: "Invite code" }).inputValue();
  await b.page.locator("#invite").fill(code);
  await b.page.getByRole("button", { name: "Join room" }).tap();
  for (const { page } of [a, b]) await roomButton(page).waitFor();
}

async function play(browser: Browser, { name, create, act, sound, named }: Game) {
  const { server, sockets, rooms } = create();
  const errors: string[] = [];
  const pages: Page[] = [];
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/`;
    async function open(width: number, height: number, hasTouch: boolean) {
      // A small canvas bitmap keeps software WebGL quick. It does not change the layout.
      const page = await browser.newPage({ viewport: { width, height }, hasTouch, deviceScaleFactor: 0.25 });
      pages.push(page);
      page.setDefaultTimeout(20_000);
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => {
        if (message.type() === "error") errors.push(`${message.location().url} ${message.text()}`);
      });
      // Two software WebGL pages at full speed starve the host. Input and snapshots do not need these frames.
      await page.addInitScript(() => {
        window.requestAnimationFrame = draw => window.setTimeout(() => draw(performance.now()), 100);
        window.cancelAnimationFrame = id => window.clearTimeout(id);
      });
      if (sound) await page.addInitScript(recordTones);
      const player = follow(page);
      await page.goto(url);
      await page.locator("#invite").waitFor();
      return player;
    }
    const a = await open(800, 600, false);
    const b = await open(390, 844, true);
    if (named) {
      // The pages keep the names, so the next rooms have them too.
      await a.page.getByRole("textbox", { name: "Your name (optional)" }).fill(longName);
      await b.page.getByRole("textbox", { name: "Your name (optional)" }).fill(hebrewName);
    }
    await start([a, b]);
    async function round(label: string) {
      try {
        for (const player of [a, b]) await act(player);
      } catch (cause) {
        throw new Error(`${name}: ${label}`, { cause });
      }
    }
    async function heard() {
      if (!sound) return;
      assert.equal(await a.page.locator(sound).getAttribute("aria-pressed"), "true", name);
      // The page records only the tones that a running context plays.
      const { length } = await tones(a.page);
      await a.page.waitForFunction(length => window.tones.length > length, length);
    }
    if (sound) {
      await a.page.locator(sound).click();
      await a.page.locator(`${sound}[aria-pressed="true"]`).waitFor();
    }
    await round("first actions");
    await checkRoomButton(b.page, name);
    if (named) await checkNames([a, b], name, named);

    // A button that the guest still holds must not act in the next room. A click without a pointer keeps the hold.
    const held = b.page.locator("[data-held]");
    await b.page.evaluate(() => {
      for (const key of ["sprint", "jump", "throw"])
        document.querySelector<HTMLButtonElement>(`[data-key="${key}"]`)?.click();
    });
    if (await b.page.locator('[data-key="sprint"], [data-key="throw"]').count()) assert(await held.count());

    // The same pages can start another match without a reload. The guest joins at the same epoch as before.
    const first = rooms.list()[0]?.roomId;
    await roomButton(a.page).click();
    await a.page.getByRole("button", { name: "End match" }).click();
    await a.page.getByRole("button", { name: "End for everyone" }).click();
    for (const { page } of [a, b]) await page.locator("#invite").waitFor();
    await start([a, b]);
    assert.equal(await held.count(), 0, `${name}: a hold stays in the next room`);
    const roomId = rooms.list()[0]?.roomId;
    assert.notEqual(roomId, first);
    await round("in a second room");
    await heard();

    await a.page.context().setOffline(true);
    try {
      await lobby(a.page).getByText("Offline").waitFor();
      await lobby(b.page).getByText("Match paused").waitFor();
      // The game must not act behind the dialog. In Castle Crash this key would connect a bot through a second lobby.
      await b.page.evaluate(() =>
        document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true })),
      );
      assert.equal(await lobby(b.page).count(), 1);
    } finally {
      await a.page.context().setOffline(false);
    }
    for (const { page } of [a, b]) await roomButton(page).waitFor();
    await round("after a lost connection");
    await heard();

    await b.page.reload();
    for (const { page } of [a, b]) await roomButton(page).waitFor();
    await b.until("resumed match", ({ phase, slot }) => phase === "playing" && slot === 1);
    await round("after a reload");
    if (named) await b.page.locator(named.shows).filter({ hasText: longName }).waitFor();
    assert.equal(rooms.list()[0]?.roomId, roomId);
    assert.equal(rooms.list().length, 1);
    assert.deepEqual(errors, [], name);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await rooms.stop();
  }
}

/** A fox that moves when the rival drops must stand while the match is paused. */
async function pausedFox(browser: Browser, name: string, { server, sockets, rooms }: Host) {
  const pages: Page[] = [];
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}`;
    const open = async () => {
      const page = await browser.newPage({ hasTouch: true });
      pages.push(page);
      page.setDefaultTimeout(20_000);
      // Record the state of each frame instead of a slow software picture.
      const body = `
        import { createScene as create } from "/scene.js?real";
        export * from "/scene.js?real";
        export const createScene = async canvas => ({
          ...(await create(canvas)),
          draw: state => { window.motions = state.players.map(player => player.motion); },
        });`;
      await page.route("**/scene.js", route => route.fulfill({ contentType: "text/javascript", body }));
      await page.route("**/scene.js?real", async route =>
        route.fulfill({ response: await route.fetch({ url: `${url}/scene.js` }) }),
      );
      const player = follow(page);
      await page.goto(url);
      await page.locator("#invite").waitFor();
      return player;
    };
    const a = await open();
    const b = await open();
    await start([a, b]);
    const motion = ({ state }: RoomSnapshot<unknown>) => (state as Valley | Forest).players[1]?.motion;
    await Promise.all([
      b.until("walk", frame => motion(frame) === "walk"),
      b.page.waitForFunction(() => "motions" in window && String(window.motions).includes("walk")),
      b.page.keyboard.down("d"),
    ]);
    const paused = b.until("paused", ({ phase }) => phase === "paused");
    await a.page.close();
    await paused;
    assert.equal(motion(b.frame), "walk", `${name}: the fox stopped before the pause`);
    await lobby(b.page).getByText("Match paused").waitFor();
    // Forget the frames from before the pause.
    await b.page.evaluate(() => Reflect.deleteProperty(window, "motions"));
    const drawn = await b.page.waitForFunction(() => "motions" in window && String(window.motions));
    assert.equal(await drawn.jsonValue(), "idle,idle", `${name}: a fox moves during a pause`);
  } finally {
    await Promise.allSettled(pages.map(page => page.close()));
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
    await rooms.stop();
  }
}

/** Play every other two-player example by invite. The WebGL games need their own browser. */
export async function exampleRooms(only: readonly string[] = []) {
  const names = games.map(({ name }) => name);
  const chosen = chosenParts(names, only);
  const browser = await launchChrome({ args: ["--enable-unsafe-swiftshader"] });
  try {
    for (const game of games) if (chosen.includes(game.name)) await play(browser, game);
    for (const [name, create] of [
      ["Echo Valley", createValleyRooms],
      ["Wildwood", createWildwoodRooms],
    ] as const)
      if (chosen.includes(name)) await pausedFox(browser, name, create());
    console.log(`Example rooms browser check passed: ${chosen.join(", ")}`);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] === import.meta.filename) await exampleRooms(process.argv.slice(2));
