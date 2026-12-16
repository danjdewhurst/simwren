import assert from "node:assert/strict";
import { once } from "node:events";
import type { Browser } from "playwright-core";
import { createBurrowHost } from "../examples/burrow/serve.ts";

/**
 * Check the sprite, layer and camera helpers with real canvas pixels, then play Burrow Run: the camera follows the
 * local wren and the scoreboard keeps its pixels. Frame selection and layer order use fixed animation times.
 */
export async function burrowSprites(browser: Browser) {
  const { server, sockets } = createBurrowHost();
  const page = await browser.newPage({ viewport: { width: 640, height: 900 } });
  const errors: string[] = [];
  page.setDefaultTimeout(10_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal: AbortSignal.timeout(5000) });
    const address = server.address();
    assert(address && typeof address === "object");
    const [socket] = await Promise.all([
      page.waitForEvent("websocket"),
      page.goto(`http://127.0.0.1:${address.port}/`),
    ]);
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
        art.animate(sheet, { frames: [0, 1, 2, 3], fps: 8 }, ms, box);
        return pixel(4, 4);
      });
      art.animate(sheet, { frames: [1, 2], fps: 8, loop: false }, 10_000, box);
      const held = pixel(4, 4);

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
      art.animate(sheet, { frames: [2], fps: 1 }, 0, box);
      after.push(state());
      art.camera({ x: 4, y: 2, zoom: 2 }, mess);
      after.push(state());
      art.layers([
        { layer: 1, draw: mess },
        { layer: 0, draw: mess },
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
        art.animate(sheet, { frames: [0, 4], fps: 8 }, 0, box);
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
      return { frames, held, before, after, invalid, top: pixel(20, 20), origin: pixel(1, 1) };
    });
    const [red, green, blue, yellow] = ["255,0,0,255", "0,255,0,255", "0,0,255,255", "255,255,0,255"];
    assert.deepEqual(helpers.frames, [red, red, green, blue, yellow, yellow, red]);
    assert.equal(helpers.held, blue);
    assert.deepEqual(helpers.after, Array(4).fill(helpers.before));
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
      const frameOf = (x: number, y: number) => {
        const [r] = art.ctx.getImageData(x, y, 1, 1).data;
        return Math.round((r ?? 0) / 20);
      };
      // Both wrens stand on the door tile, the moment after a level change.
      const start = rules.game.initial();
      const door = start.world.entities.find(entity => entity.kind === "door");
      if (!door) throw new Error("Missing door");
      const entities = start.world.entities.map(entity =>
        entity.kind === "player" ? { ...entity, x: door.x, y: door.y } : entity,
      );
      const state = { ...start, world: { ...start.world, entities } };
      const before = JSON.stringify(state);
      const camera = { x: 0, y: -render.hud };
      const seed = state.world.entities.find(entity => entity.kind === "seed");
      if (!seed) throw new Error("Missing seed");
      const sample = (slot: number, time: number) => {
        render.drawBurrow(art, sheet, { slot, connected: [true, true], state }, { time, camera });
        // Columns of the door tile: Coral alone on the left, both wrens in the middle, Sky alone on the right.
        const y = door.y * render.tile + render.hud + 20;
        const x = door.x * render.tile;
        return {
          left: frameOf(x - 2, y),
          middle: frameOf(x + 16, y),
          right: frameOf(x + 34, y),
          seed: frameOf(seed.x * render.tile + 16, seed.y * render.tile + render.hud + 16),
        };
      };
      const frames = [0, 166, 167, 500, 667].map(time => sample(0, time));
      const sky = sample(1, 167);

      // The scoreboard keeps its pixels while the camera moves. The world below it changes.
      const pixels = (y: number, height: number) => Array.from(art.ctx.getImageData(0, y, 256, height).data);
      const shot = (x: number) => {
        render.drawBurrow(
          art,
          sheet,
          { slot: 0, connected: [true, true], state },
          { time: 0, camera: { x, y: 0 } },
        );
        return { board: pixels(0, render.hud), world: pixels(render.hud, 192 - render.hud) };
      };
      const [near, far] = [shot(0), shot(96)];
      return {
        frames,
        sky,
        board: JSON.stringify(near.board) === JSON.stringify(far.board),
        world: JSON.stringify(near.world) === JSON.stringify(far.world),
        unchanged: JSON.stringify(state) === before,
      };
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
    assert.deepEqual(
      { board: scene.board, world: scene.world, unchanged: scene.unchanged },
      { board: true, world: false, unchanged: true },
    );

    // Live play: Coral walks right. The camera follows and the scoreboard pixels stay the same.
    const canvas = page.locator("canvas");
    const board = () =>
      canvas.evaluate((node: HTMLCanvasElement) =>
        Array.from(node.getContext("2d")?.getImageData(0, 0, node.width, 24).data ?? []).join(),
      );
    await page.waitForFunction(() => document.querySelector("canvas")?.dataset.cameraX === "0");
    const first = await board();
    for (let x = 2; x <= 7; x++) {
      // Wait for each step, because the room keeps only the last command per tick.
      const moved = socket.waitForEvent("framereceived", {
        predicate: ({ payload }) => {
          const { state } = JSON.parse(String(payload));
          return state.world.entities.some(
            (entity: { id: string; x: number }) => entity.id === "player-0" && entity.x === x,
          );
        },
      });
      await page.keyboard.press("ArrowRight");
      await moved;
    }
    await page.waitForFunction(() => document.querySelector("canvas")?.dataset.cameraX === "112");
    assert.equal(await board(), first);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}
