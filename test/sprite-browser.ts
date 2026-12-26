import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import type { Browser, Page, WebSocket } from "playwright-core";
import { png } from "../examples/assets/media.ts";
import { type Burrow, game } from "../examples/burrow/game.ts";
import { createBurrowHost } from "../examples/burrow/serve.ts";

declare global {
  interface Window {
    /** Calls to requestAnimationFrame from the page. */
    frameRequests: number;
    /** Resolve after two animation frames, without a count. */
    nextFrames: () => Promise<void>;
    /** Values written to the canvas data-camera-x attribute. */
    cameraLog: string[];
    /** The column of Coral in each picture, from the sprite sheet row that the page draws. */
    wrenLog: number[];
  }
}

const rgb = (hex: string) =>
  [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16)).join(",") + ",255";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: AbortSignal.timeout(5000) });
  const address = server.address();
  assert(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}/`;
}

async function open(browser: Browser, url: string, setup?: (page: Page) => Promise<unknown>) {
  const page = await browser.newPage({ viewport: { width: 640, height: 900 } });
  const errors: string[] = [];
  page.setDefaultTimeout(10_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  // Count the page's animation frame requests. The test waits with the original function.
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window);
    window.frameRequests = 0;
    window.requestAnimationFrame = callback => {
      window.frameRequests++;
      return request(callback);
    };
    window.nextFrames = () => new Promise(resolve => request(() => request(() => resolve())));
  });
  await setup?.(page);
  const [socket] = await Promise.all([page.waitForEvent("websocket"), page.goto(url)]);
  return { page, socket, errors };
}

/** Press a key and wait for the snapshot where the wren in `slot` stands at column x. */
async function walk(page: Page, socket: WebSocket, key: string, slot: number, x: number) {
  const moved = socket.waitForEvent("framereceived", {
    predicate: ({ payload }) => {
      const { state } = JSON.parse(String(payload));
      return state.world.entities.some(
        (entity: { id: string; x: number }) => entity.id === `player-${slot}` && entity.x === x,
      );
    },
  });
  await page.keyboard.press(key);
  await moved;
}

const pixelAt = (page: Page, x: number, y: number) =>
  page.evaluate(
    async ([x, y]) => {
      await window.nextFrames();
      const canvas = document.querySelector("canvas") as HTMLCanvasElement;
      return Array.from(canvas.getContext("2d")?.getImageData(x, y, 1, 1).data ?? []).join(",");
    },
    [x, y] as const,
  );

const frameRequests = (page: Page) =>
  page.evaluate(async () => {
    const before = window.frameRequests;
    for (let i = 0; i < 4; i++) await window.nextFrames();
    return window.frameRequests - before;
  });

/**
 * Check the sprite, layer and camera helpers with real canvas pixels, then play Burrow Run. Frame selection and
 * layer order use fixed animation times. Live play checks the visible text scores, the edge markers, the eased
 * and reduced-motion cameras, the fallback without sprites, a draw failure, the result message and a disconnect.
 */
export async function burrowSprites(browser: Browser) {
  const { server, sockets } = createBurrowHost();
  // A match one seed from the end: only one seed remains, beside Coral's start.
  const last = (): Burrow => {
    const start = game.initial();
    const coral = start.world.entities.find(entity => entity.id === "player-0");
    assert(coral);
    const seed = { id: "seed-last", kind: "seed", x: coral.x + 1, y: coral.y };
    const entities = [...start.world.entities.filter(entity => entity.kind !== "seed"), seed];
    const collected = Array.from({ length: 6 }, (_, i) => `gone-${i}`);
    return { ...start, collected, world: { ...start.world, entities } };
  };
  const ending = createBurrowHost({ ...game, initial: last });
  const pages: Page[] = [];
  try {
    const url = await listen(server);
    const first = await open(browser, url);
    const { page, socket } = first;
    pages.push(page);
    await page.getByText(/Solo practice/).waitFor();

    const helpers = await page.evaluate(async () => {
      const entry = "/src/client/ui.js";
      const { canvas2d }: typeof import("../src/client/ui.ts") = await import(entry);
      // A probe sheet: four solid 4 × 4 frames.
      const colors = ["#ff0000", "#00ff00", "#0000ff", "#ffff00"];
      const image = document.createElement("canvas");
      image.width = 16;
      image.height = 4;
      const paint = image.getContext("2d") as CanvasRenderingContext2D;
      colors.forEach((color, i) => {
        paint.fillStyle = color;
        paint.fillRect(i * 4, 0, 4, 4);
      });
      const sheet = {
        image,
        count: 4,
        frame: (i: number) => ({ x: i * 4, y: 0, width: 4, height: 4 }),
      };
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 40;
      const art = canvas2d(canvas);
      const { ctx } = art;
      const pixel = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data).join(",");
      const box = { x: 0, y: 0, width: 8, height: 8 };
      const frames = [0, 124.9, 125, 250, 375, 499.9, 500].map(ms => {
        art.animate(sheet, box, { frames: [0, 1, 2, 3], fps: 8 }, ms);
        return pixel(4, 4);
      });
      art.animate(sheet, box, { frames: [1, 2], fps: 8, loop: false }, 10_000);
      const held = pixel(4, 4);
      // At 7 fps, frame 15 starts at 15000 / 7 ms, where the plain quotient rounds down to 14.
      const exact = [(15 * 1000) / 7, (16 * 1000) / 7].map(ms => {
        art.animate(sheet, box, { frames: [0, 1, 2, 3], fps: 7 }, ms);
        return pixel(4, 4);
      });

      // A caller's state must survive every helper, including a draw that throws.
      ctx.setTransform(1, 0, 0, 1, 2, 3);
      ctx.fillStyle = "#abcdef";
      ctx.globalAlpha = 0.75;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.rect(30, 30, 4, 4);
      const state = () =>
        JSON.stringify([
          ctx.getTransform().toString(),
          ctx.fillStyle,
          ctx.globalAlpha,
          ctx.lineWidth,
          ctx.isPointInPath(33, 34),
        ]);
      const before = state();
      const after: string[] = [];
      const mess = () => {
        ctx.translate(5, 5);
        ctx.fillStyle = "#000000";
        ctx.globalAlpha = 0.1;
        ctx.lineWidth = 9;
      };
      art.animate(sheet, box, { frames: [2], fps: 1 }, 0);
      after.push(state());
      art.camera({ x: 4, y: 2, zoom: 2 }, mess);
      after.push(state());
      // The first item changes the state. The second must start with the state from before the call.
      const starts: string[] = [];
      art.layers([
        {
          layer: 0,
          draw() {
            starts.push(state());
            mess();
          },
        },
        { layer: 0, draw: () => starts.push(state()) },
      ]);
      after.push(state());
      try {
        art.camera({ x: 0, y: 0 }, () =>
          art.layers([
            {
              layer: 0,
              draw() {
                mess();
                throw new Error("draw failed");
              },
            },
          ]),
        );
      } catch {
        after.push(state());
      }
      let invalid = "";
      try {
        art.animate(sheet, box, { frames: [0, 4], fps: 8 }, 0);
      } catch (error) {
        invalid = (error as Error).name;
      }

      // Layer order and the camera in pixels. The colors overlap at canvas point (20, 20).
      ctx.reset();
      art.camera({ x: 10, y: 10, zoom: 2 }, () =>
        art.layers([
          { layer: 1, draw: () => art.rect(19, 19, 2, 2, "#0000ff") },
          { layer: 0, depth: 9, draw: () => art.rect(19, 19, 2, 2, "#ff0000") },
          { layer: 1, draw: () => art.rect(19, 19, 2, 2, "#00ff00") },
          { layer: 0, draw: () => art.rect(10, 10, 1, 1, "#ffff00") },
        ]),
      );
      return { frames, held, exact, before, after, starts, invalid, top: pixel(20, 20), origin: pixel(1, 1) };
    });
    const [red, green, blue, yellow] = ["255,0,0,255", "0,255,0,255", "0,0,255,255", "255,255,0,255"];
    assert.deepEqual(helpers.frames, [red, red, green, blue, yellow, yellow, red]);
    assert.equal(helpers.held, blue);
    // Clip frames 15 and 16 are sheet frames 3 and 0.
    assert.deepEqual(helpers.exact, [yellow, red]);
    assert.deepEqual(helpers.after, Array(4).fill(helpers.before));
    assert.deepEqual(helpers.starts, [helpers.before, helpers.before]);
    assert.equal(helpers.invalid, "RangeError");
    assert.equal(helpers.top, green);
    assert.equal(helpers.origin, yellow);

    const scene = await page.evaluate(async () => {
      const load = (path: string) => import(path);
      const ui: typeof import("../src/client/ui.ts") = await load("/src/client/ui.js");
      const render: typeof import("../examples/burrow/render.ts") = await load("/render.js");
      const rules: typeof import("../examples/burrow/game.ts") = await load("/game.js");
      // A probe sheet with one solid color per frame shows which frame each sprite uses.
      const image = document.createElement("canvas");
      image.width = 64;
      image.height = 48;
      const paint = image.getContext("2d") as CanvasRenderingContext2D;
      for (let i = 0; i < 12; i++) {
        paint.fillStyle = `rgb(${i * 20}, ${250 - i * 20}, 128)`;
        paint.fillRect((i % 4) * 16, Math.floor(i / 4) * 16, 16, 16);
      }
      const sheet = {
        image,
        count: 12,
        frame: (i: number) => ({ x: (i % 4) * 16, y: Math.floor(i / 4) * 16, width: 16, height: 16 }),
      };
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 192;
      const art = ui.canvas2d(canvas);
      const rgba = (x: number, y: number) => Array.from(art.ctx.getImageData(x, y, 1, 1).data).join(",");
      const frameOf = (x: number, y: number) => {
        const [r] = art.ctx.getImageData(x, y, 1, 1).data;
        return Math.round((r ?? 0) / 20);
      };
      const start = rules.game.initial();
      const placed = (spots: Record<number, { x: number; y: number }>) => ({
        ...start,
        world: {
          ...start.world,
          entities: start.world.entities.map(entity => {
            const spot = entity.kind === "player" ? spots[Number(entity.id.slice(7))] : undefined;
            return spot ? { ...entity, x: spot.x, y: spot.y } : entity;
          }),
        },
      });
      // Both wrens stand on the door tile, the moment after a level change.
      const door = start.world.entities.find(entity => entity.kind === "door");
      if (!door) throw new Error("Missing door");
      const state = placed({ 0: door, 1: door });
      const before = JSON.stringify(state);
      const camera = { x: 0, y: 0 };
      const seed = state.world.entities.find(entity => entity.kind === "seed");
      if (!seed) throw new Error("Missing seed");
      const sample = (slot: number, time: number) => {
        render.drawBurrow(art, sheet, { slot, connected: [true, true], state }, { time, camera });
        // Columns of the door tile: Coral alone on the left, both wrens in the middle, Sky alone on the right.
        const y = door.y * render.tile + 20;
        const x = door.x * render.tile;
        return {
          left: frameOf(x - 2, y),
          middle: frameOf(x + 16, y),
          right: frameOf(x + 34, y),
          seed: frameOf(seed.x * render.tile + 16, seed.y * render.tile + 16),
        };
      };
      const frames = [0, 166, 167, 500, 667].map(time => sample(0, time));
      const sky = sample(1, 167);

      // On different rows the wren with the larger y draws last, whichever wren is local.
      const order = (slot: number, spots: Record<number, { x: number; y: number }>) => {
        const drawn: string[] = [];
        const probe = {
          ...art,
          animate(...args: Parameters<typeof art.animate>) {
            const clip = args[2];
            if (clip !== render.clips.seed) drawn.push(clip === render.clips.wren[0] ? "Coral" : "Sky");
            art.animate(...args);
          },
        };
        render.drawBurrow(
          probe,
          sheet,
          { slot, connected: [true, true], state: placed(spots) },
          { time: 0, camera },
        );
        return drawn;
      };
      const rows = [0, 1].flatMap(slot => [
        order(slot, { 0: { x: 5, y: 5 }, 1: { x: 5, y: 4 } }),
        order(slot, { 0: { x: 5, y: 4 }, 1: { x: 5, y: 5 } }),
      ]);

      // Without a sheet, circles in the wren and seed colors stand in for the sprites.
      const shapes = placed({});
      render.drawBurrow(
        art,
        null,
        { slot: 0, connected: [true, false], state: shapes },
        {
          time: 0,
          camera: { x: 0, y: 96 },
        },
      );
      const fallback = { coral: rgba(44, 146), seed: rgba(144, 48) };
      return { frames, sky, rows, fallback, unchanged: JSON.stringify(state) === before };
    });
    // Coral uses frames 0–3 and Sky 4–7 at 6 fps. Seeds use 8–11 at 4 fps. The local wren draws on top.
    assert.deepEqual(scene.frames, [
      { left: 0, middle: 0, right: 4, seed: 8 },
      { left: 0, middle: 0, right: 4, seed: 8 },
      { left: 1, middle: 1, right: 5, seed: 8 },
      { left: 3, middle: 3, right: 7, seed: 10 },
      { left: 0, middle: 0, right: 4, seed: 10 },
    ]);
    assert.deepEqual(scene.sky, { left: 1, middle: 5, right: 5, seed: 8 });
    assert.deepEqual(scene.rows, [
      ["Sky", "Coral"],
      ["Coral", "Sky"],
      ["Sky", "Coral"],
      ["Coral", "Sky"],
    ]);
    assert.deepEqual(scene.fallback, { coral: rgb("#ff946c"), seed: rgb("#d78132") });
    assert(scene.unchanged);

    // The scores are real text above the canvas, at the page font size. The canvas points to them.
    const text = await page.evaluate(() => {
      const scores = document.querySelector("#scores") as HTMLElement;
      const canvas = document.querySelector("canvas") as HTMLCanvasElement;
      const item = scores.querySelector("li") as HTMLElement;
      return {
        lines: Array.from(scores.children, child => child.textContent),
        visible: scores.checkVisibility(),
        above: scores.getBoundingClientRect().bottom <= canvas.getBoundingClientRect().top,
        size: getComputedStyle(item).fontSize,
        role: canvas.getAttribute("role"),
        describedBy: canvas.getAttribute("aria-describedby"),
        status: document.querySelector("#status")?.getAttribute("role"),
      };
    });
    assert.deepEqual(text, {
      lines: ["Coral (you): 0 seeds", "Sky: not joined", "Seeds left: 7, 3 in The Meadow"],
      visible: true,
      above: true,
      size: "16px",
      role: "img",
      describedBy: "scores",
      status: "status",
    });
    // The seed at (10, 3) is off screen to the right and above the view, so a marker sits in that corner.
    await page.waitForFunction(() => document.querySelector("canvas")?.dataset.cameraX === "0");
    assert.equal(await pixelAt(page, 248, 16), rgb("#ffde89"));

    // Live play: Coral walks right. The camera eases through several positions to the new target.
    await page.evaluate(() => {
      window.cameraLog = [];
      const canvas = document.querySelector("canvas") as HTMLCanvasElement;
      new MutationObserver(() => window.cameraLog.push(canvas.dataset.cameraX ?? "")).observe(canvas, {
        attributeFilter: ["data-camera-x"],
      });
    });
    // Coral uses the first sheet row and stands 4 units to the left of its tile.
    await page.evaluate(() => {
      window.wrenLog = [];
      const draw = CanvasRenderingContext2D.prototype.drawImage as (...args: unknown[]) => void;
      CanvasRenderingContext2D.prototype.drawImage = function (this: unknown, ...args: unknown[]) {
        if (args[2] === 0) window.wrenLog.push((Number(args[5]) + 4) / 32);
        draw.apply(this, args);
      };
    });
    const settled = (x: number) => page.waitForFunction(x => window.wrenLog.at(-1) === x, x);
    for (let x = 2; x <= 7; x++) await walk(page, socket, "ArrowRight", 0, x);
    await settled(7);
    await page.waitForFunction(() => document.querySelector("canvas")?.dataset.cameraX === "112");
    const walked = await page.evaluate(() => window.wrenLog.splice(0));
    assert(walked.filter(x => !Number.isInteger(x)).length > 4, `drawn columns ${walked}`);
    assert(walked.every((x, i) => x >= (walked[i - 1] ?? 1)));
    const eased = await page.evaluate(() => window.cameraLog.splice(0));
    assert(new Set(eased).size > 4, `eased camera positions ${eased}`);
    // A camera at rest writes no attributes.
    for (let i = 0; i < 5; i++) await page.evaluate(() => window.nextFrames());
    assert.deepEqual(await page.evaluate(() => window.cameraLog), []);

    // Reduced motion: the camera holds until the wren is near the left edge, then centers it in one move.
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const x of [6, 5, 4]) await walk(page, socket, "ArrowLeft", 0, x);
    await page.waitForFunction(() => document.querySelector("canvas")?.dataset.cameraX === "16");
    assert.deepEqual(await page.evaluate(() => window.cameraLog), ["16"]);
    await settled(4);
    const stepped = await page.evaluate(() => window.wrenLog);
    assert(stepped.every(Number.isInteger), `reduced motion draws columns ${stepped}`);

    // A second player whose sprites fail to load still joins and plays. Circles stand in for the sprites.
    const second = await open(browser, url, page =>
      page.route("**/assets/sprites", route => route.fulfill({ status: 404, body: "" })),
    );
    pages.push(second.page);
    await second.page.getByText(/Two players.*The sprites did not load/).waitFor();
    await page.getByText("Sky: 0 seeds, in The Meadow").waitFor();
    await second.page.waitForFunction(() => document.querySelector("canvas")?.dataset.cameraX === "160");
    // Sky's circle at (11, 7): box x 356 + 16 − 160, y 224 + 18 − 96.
    assert.equal(await pixelAt(second.page, 212, 146), rgb("#82d5ff"));
    // Coral's page marks Sky at the right edge of its view.
    assert.equal(await pixelAt(page, 248, 144), rgb("#82d5ff"));
    await walk(second.page, second.socket, "ArrowLeft", 1, 10);

    // A draw failure stops the loop and explains it.
    await second.page.evaluate(() => {
      CanvasRenderingContext2D.prototype.clearRect = () => {
        throw new Error("draw failed");
      };
    });
    await second.page.getByText("Cannot draw the game. Reload to try again.").waitFor();
    // Later snapshots keep the message.
    for (let i = 0; i < 2; i++) await second.socket.waitForEvent("framereceived");
    assert.match(
      (await second.page.locator("#status").textContent()) ?? "",
      /Cannot draw the game\. Reload to try again\./,
    );
    assert.equal(await frameRequests(second.page), 0);
    assert(second.errors.some(error => error.includes("draw failed")));

    // A disconnect stops Coral's loop too.
    assert(await frameRequests(page));
    for (const client of sockets.clients) client.terminate();
    await page.getByText("Disconnected. Reload to rejoin.").waitFor();
    assert.equal(await frameRequests(page), 0);
    assert.deepEqual(first.errors, []);

    // The result goes to the #status live region once.
    const endingUrl = await listen(ending.server);
    const final = await open(browser, endingUrl);
    pages.push(final.page);
    await final.page.getByText(/Solo practice/).waitFor();
    await final.page.evaluate(() => {
      window.cameraLog = [];
      const status = document.querySelector("#status") as HTMLElement;
      new MutationObserver(() => window.cameraLog.push(status.textContent ?? "")).observe(status, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    await walk(final.page, final.socket, "ArrowRight", 0, 2);
    await final.page.getByText("You gather the most seeds! A new round starts soon.").waitFor();
    // Wait for two more ticks. The message must not repeat.
    for (let i = 0; i < 2; i++) await final.socket.waitForEvent("framereceived");
    await final.page.evaluate(() => window.nextFrames());
    assert.deepEqual(await final.page.evaluate(() => window.cameraLog), [
      "You gather the most seeds! A new round starts soon.",
    ]);
    assert.deepEqual(await final.page.locator("#scores li").allTextContents(), [
      "Coral (you): 1 seed",
      "Sky: not joined",
      "Seeds left: 0, 0 in The Meadow",
    ]);
    assert.deepEqual(final.errors, []);

    // A sheet with too few frames for the clips falls back to circles and keeps the game running.
    const small = png(16, 16, () => [255, 0, 255, 255]);
    const mismatch = await open(browser, endingUrl, page =>
      page.route("**/assets/sprites", route =>
        route.fulfill({ status: 200, contentType: "image/png", body: small }),
      ),
    );
    pages.push(mismatch.page);
    await mismatch.page.getByText(/The sprites do not match the game/).waitFor();
    await mismatch.page.evaluate(() => window.nextFrames());
    assert(await frameRequests(mismatch.page));
    assert.deepEqual(mismatch.errors, []);
  } finally {
    for (const page of pages) await page.close();
    for (const host of [{ server, sockets }, ending]) {
      for (const socket of host.sockets.clients) socket.terminate();
      host.sockets.close();
      if (host.server.listening) host.server.close();
    }
  }
}

/** Walk in Burrow Run with held, quick and assistive presses, and use a door during a step. */
export async function burrowWalk(browser: Browser) {
  const { server, sockets } = createBurrowHost();
  // Coral starts on the door.
  const onDoor = (): Burrow => {
    const start = game.initial();
    const door = start.world.entities.find(entity => entity.kind === "door");
    assert(door);
    const entities = start.world.entities.map(entity =>
      entity.id === "player-0" ? { ...entity, x: door.x, y: door.y } : entity,
    );
    return { ...start, world: { ...start.world, entities } };
  };
  const doorway = createBurrowHost({ ...game, initial: onDoor });
  const pages: Page[] = [];
  async function start(url: string) {
    const opened = await open(browser, url);
    pages.push(opened.page);
    let state: Burrow | undefined;
    opened.socket.on("framereceived", ({ payload }) => {
      state = JSON.parse(String(payload)).state;
    });
    await opened.page.getByText(/Solo practice/).waitFor();
    const place = () => state?.world.entities.find(entity => entity.id === "player-0");
    async function until(ready: () => boolean, reason: string) {
      for (const limit = Date.now() + 15_000; !ready(); ) {
        assert(Date.now() < limit, reason);
        await opened.socket.waitForEvent("framereceived");
      }
    }
    await until(() => state !== undefined, "no snapshot");
    return {
      ...opened,
      place,
      level: () => state?.world.level,
      until,
      reach: (ready: (x: number) => boolean) =>
        until(() => ready(place()?.x ?? -1), "the wren stopped early"),
      /** Wait for the steps on their way, then check that the wren stands still. */
      async rest() {
        for (let i = 0; i < 4; i++) await opened.socket.waitForEvent("framereceived");
        const x = place()?.x;
        for (let i = 0; i < 4; i++) await opened.socket.waitForEvent("framereceived");
        assert.equal(place()?.x, x, "the wren still walks");
        return x;
      },
    };
  }
  try {
    const { page, errors, place, reach, rest } = await start(await listen(server));
    await page.keyboard.down("ArrowRight");
    await reach(x => x >= 5);
    await page.keyboard.up("ArrowRight");
    const far = (await rest()) ?? 0;

    // Two presses in one tick give two tiles.
    await page.evaluate(() => {
      for (const type of ["keydown", "keyup", "keydown", "keyup"])
        document.body.dispatchEvent(
          new KeyboardEvent(type, { key: "a", code: "KeyA", bubbles: true, cancelable: true }),
        );
    });
    assert.equal(await rest(), far - 2);
    // A click without a pointer comes from assistive technology. It takes one step, as a tap does.
    const right = page.getByRole("button", { name: "Right" });
    await right.evaluate((button: HTMLButtonElement) => button.click());
    assert.equal(await rest(), far - 1);
    await right.click();
    assert.equal(await rest(), far);
    // A press that ends outside the button has no click, so the next assistive click still counts.
    const left = page.getByRole("button", { name: "Left" });
    await left.hover();
    await page.mouse.down();
    await page.mouse.move(0, 0);
    await page.mouse.up();
    const after = (await rest()) ?? 0;
    assert(after < far);
    await right.evaluate((button: HTMLButtonElement) => button.click());
    assert.equal(await rest(), after + 1);
    await left.evaluate((button: HTMLButtonElement) => button.click());
    assert.equal(await rest(), after);

    // A second key for the same direction does not stop the walk.
    await page.evaluate(() => {
      const key = (type: string, key: string, code: string) =>
        document.body.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
      key("keydown", "ArrowLeft", "ArrowLeft");
      key("keydown", "a", "KeyA");
      key("keyup", "a", "KeyA");
    });
    await reach(x => x === 1);
    await page.evaluate(() =>
      document.body.dispatchEvent(
        new KeyboardEvent("keyup", { key: "ArrowLeft", code: "ArrowLeft", bubbles: true }),
      ),
    );
    await rest();

    // Focus loss drops the presses that wait.
    await page.evaluate(() => {
      for (const type of ["keydown", "keyup", "keydown", "keyup", "keydown", "keyup"])
        document.body.dispatchEvent(
          new KeyboardEvent(type, { key: "d", code: "KeyD", bubbles: true, cancelable: true }),
        );
      window.dispatchEvent(new Event("blur"));
    });
    assert.equal(await rest(), 2);

    await page.keyboard.down("d");
    await reach(x => x >= 5);
    await page.keyboard.up("d");
    const turn = (await rest()) ?? 0;
    await left.hover();
    await page.mouse.down();
    await reach(x => x <= turn - 3);
    await page.mouse.up();
    await rest();
    assert.deepEqual(errors, []);

    // A thumb that drifts on a held button keeps the walk and does not scroll the page.
    const rightBox = await right.boundingBox();
    assert(rightBox);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await page.evaluate(() => {
      const { dataset } = document.body;
      document.addEventListener("pointercancel", () => (dataset.cancelled = "yes"), true);
    });
    const thumb = (type: "touchStart" | "touchMove" | "touchEnd", drift = 0) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: rightBox.x + 8 + drift, y: rightBox.y + 8 + drift }],
      });
    await thumb("touchStart");
    for (let drift = 2; drift <= 30; drift += 2) await thumb("touchMove", drift);
    const begin = place()?.x ?? 0;
    await reach(x => x >= begin + 3);
    assert.equal(await page.evaluate(() => document.body.dataset.cancelled), undefined);
    await thumb("touchEnd");
    await rest();
    assert.deepEqual(errors, []);

    const door = await start(await listen(doorway.server));
    assert.equal(door.level(), "meadow");
    await door.page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#door")?.disabled);
    // The tile below the door is a wall, so the wren stays on the door while it pushes.
    await door.page.keyboard.down("ArrowDown");
    await door.page.keyboard.press("e");
    await door.until(() => door.level() === "hollow", "the door did not open");
    assert.deepEqual(door.errors, []);
  } finally {
    for (const page of pages) await page.close();
    for (const host of [{ server, sockets }, doorway]) {
      for (const socket of host.sockets.clients) socket.terminate();
      host.sockets.close();
      if (host.server.listening) host.server.close();
    }
  }
}
