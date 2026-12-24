import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { sample } from "../../examples/studio/sample.ts";
import type { State } from "../../examples/studio/game.ts";
import type { Snapshot } from "../../src/game.ts";
import { withGame } from "../studio-export.ts";
import { downloadFrom, type StudioFixture } from "./fixture.ts";

/** Follow the position of this page's own player in the host's snapshots. */
function follow(page: Page) {
  let latest: Snapshot<State> | undefined;
  page.on("websocket", socket =>
    socket.on("framereceived", ({ payload }) => {
      latest = JSON.parse(payload.toString());
    }),
  );
  function position() {
    const player = latest?.state.players[latest.slot];
    assert(player);
    return { x: player.x, z: player.z };
  }
  /**
   * Wait until the player stands still for 10 host ticks, so an earlier step cannot count for the next check.
   * On a busy host the snapshots can pause, and a fixed time would then take an old position.
   */
  async function rest() {
    let last = position();
    let since = latest?.tick ?? 0;
    for (let i = 0; i < 600; i++) {
      await page.waitForTimeout(50);
      const now = position();
      const tick = latest?.tick ?? 0;
      if (now.x !== last.x || now.z !== last.z || tick < since) [last, since] = [now, tick];
      else if (tick - since >= 10) return now;
    }
    throw new Error("The player keeps moving");
  }
  async function changed(from: { x: number; z: number }, axis: "x" | "z", sign: 1 | -1) {
    for (let i = 0; i < 600; i++) {
      if ((position()[axis] - from[axis]) * sign > 0) return;
      await page.waitForTimeout(50);
    }
    throw new Error(`The player did not move along ${sign > 0 ? "+" : "-"}${axis}`);
  }
  return { rest, changed };
}

/** Send a key press of a fixed length, so slow automation cannot stretch a tap. */
const tap = (page: Page, code: string, key: string, ms: number) =>
  page.evaluate(
    async ([code, key, ms]) => {
      const init = { code, key, bubbles: true };
      document.body.dispatchEvent(new KeyboardEvent("keydown", init));
      await new Promise(resolve => setTimeout(resolve, ms));
      document.body.dispatchEvent(new KeyboardEvent("keyup", init));
    },
    [code, key, ms] as const,
  );

/** Walk with real keys until the drawn explorer passes a point. Timing checks use the fake clock below. */
async function walkOnScreen(page: Page) {
  await page.setViewportSize({ width: 320, height: 240 });
  await page.evaluate(async () => {
    const { Scene } = await import("three");
    const original = Scene.prototype.onBeforeRender;
    Scene.prototype.onBeforeRender = function (...args) {
      // Only an explorer has two boot groups inside it. The first explorer is the NPC.
      const player = this.children.filter(
        node =>
          node.children.filter(child => child.type === "Group" && child.children.length === 1).length === 2,
      )[1];
      if (player) document.body.dataset.x = String(player.position.x);
      original.apply(this, args);
    };
  });
  for (const [key, sign] of [
    ["ArrowRight", 1],
    ["ArrowLeft", -1],
  ] as const) {
    await page.keyboard.down(key);
    const from = await page.waitForFunction(() => document.body.dataset.x, undefined, { timeout: 60000 });
    await page.waitForFunction(
      ([from, sign]) => (Number(document.body.dataset.x) - from) * sign >= 0.5,
      [Number(await from.jsonValue()), sign] as const,
      { timeout: 60000 },
    );
    await page.keyboard.up(key);
  }
}

/** Run the viewport on a fake clock at 60 frames per second, so a slow host gives the same pictures. */
function playPictures(page: Page) {
  return page.evaluate(async () => {
    const load = (path: string) => import(path);
    const [{ createViewport }, { createGame }, { sample }, { Scene }] = await Promise.all(
      ["/viewport.js", "/game.js", "/sample.js", "/three.module.js"].map(load),
    );
    const level = { ...sample, objects: [] };
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:fixed;width:200px;height:150px";
    document.body.append(canvas);
    const view = createViewport(canvas);
    // Draw once for real to find the first explorer. Later pictures only read its pose.
    const original = Scene.prototype.onBeforeRender;
    let scene: import("three").Scene | undefined;
    Scene.prototype.onBeforeRender = function () {
      scene = this;
    };
    view.show(level);
    Scene.prototype.onBeforeRender = original;
    const player = scene?.children.filter(
      node =>
        node.children.filter(child => child.type === "Group" && child.children.length === 1).length === 2,
    )[1];
    const boot = player?.children.find(child => child.type === "Group");
    if (!player || !boot) throw new Error("Missing explorer");
    // The first size report draws too.
    for (let i = 0; i < 3; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    let pictures: { x: number; yaw: number; swing: number }[] = [];
    view.observeRender(() =>
      pictures.push({ x: player.position.x, yaw: player.rotation.y, swing: Math.abs(boot.rotation.x) }),
    );
    const raf = window.requestAnimationFrame;
    const clock = performance.now;
    let now = clock.call(performance);
    let frame: FrameRequestCallback | undefined;
    window.requestAnimationFrame = next => {
      frame = next;
      return 1;
    };
    performance.now = () => now;
    try {
      const game = createGame(level);
      let state = game.initial();
      let tick = 0;
      let connected = [true, true];
      const draw = (frames: number) => {
        for (let i = 0; i < frames; i++) {
          const next = frame;
          frame = undefined;
          next?.(now);
          now += 50 / 3;
        }
      };
      const send = () => view.receive({ slot: 0, connected, tick: ++tick, state });
      const run = (x: number, ticks: number, frames = 3) => {
        pictures = [];
        for (let i = 0; i < ticks; i++) {
          state = game.step(state, [{ x, z: 0 }, null]);
          send();
          draw(frames);
          if (!frames) now += 50;
        }
        return [...pictures];
      };
      run(0, 10);
      const still = run(0, 20);
      const right = run(1, 20);
      const stop = run(0, 20);
      const rest = run(0, 20);
      const left = run(-1, 20);
      run(0, 20);
      // One long frame covers more than 2 m.
      run(1, 12, 0);
      draw(1);
      const long = run(0, 20);
      // The other seat empties in the middle of a walk.
      run(-1, 3);
      connected = [true, false];
      const seat = run(0, 1);
      run(0, 20);
      // The same position with another roster still needs a picture.
      connected = [true, true];
      const same = run(0, 1);
      // A retry returns to a start that is less than 2 m away.
      state = game.initial();
      send();
      run(0, 20);
      run(1, 4);
      state = game.initial();
      pictures = [];
      send();
      draw(3);
      const retry = [...pictures];
      run(0, 20);
      view.edit();
      const exit = run(0, 0);
      return { still, right, stop, rest, left, long, seat, same, retry, exit, pending: !!frame };
    } finally {
      window.requestAnimationFrame = raf;
      performance.now = clock;
      view.stopEffects();
      canvas.remove();
    }
  });
}

function checkPictures(seen: Awaited<ReturnType<typeof playPictures>>, reduced: boolean) {
  const { right, stop, left, long, seat, same, retry } = seen;
  const camera = { yaw: Math.PI / 8, swing: 0 };
  const near = (a = Number.NaN, b = 0) => assert(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  assert.deepEqual([seen.still, seen.rest, seen.exit, seen.pending], [[], [], [], false]);
  // The rules move a player in steps of 0.25 m.
  const between = right.filter(({ x }) => Math.abs(x * 4 - Math.round(x * 4)) > 0.01).length;
  const turning = right.filter(({ yaw }) => yaw > camera.yaw && yaw < Math.PI / 2).length;
  const swing = Math.max(...right.map(picture => picture.swing));
  if (reduced) assert.deepEqual([right.length, between, turning, swing], [20, 0, 0, 0]);
  else {
    // Three frames for each tick. The first tick has none before it to leave from.
    assert(right.length >= 57 && right.length <= 60, `${right.length} pictures for 20 ticks`);
    assert(between >= 30 && turning >= 3 && swing > 0.5, `${between} between, ${turning} turning, ${swing}`);
  }
  assert(right.every(({ x }, i) => x >= (right[i - 1]?.x ?? 0)));
  near((stop.at(-1) ?? right.at(-1))?.x, 14);
  near(right.at(-1)?.yaw, Math.PI / 2);
  near(stop.at(-1)?.swing ?? 0);
  near(Math.sin(left.at(-1)?.yaw ?? 0), -1);
  near(long.at(-1)?.yaw ?? Math.PI / 2, Math.PI / 2);
  // A new start clears the direction, the swing and the way to the last picture.
  for (const pictures of [seat, same, retry]) {
    assert(pictures.length > 0);
    for (const { yaw, swing } of pictures) assert.deepEqual({ yaw, swing }, camera);
  }
  assert(retry.every(({ x }) => x === 9));
}

export async function movement({ browser, open, errors }: StudioFixture) {
  const page = await open();
  const player = follow(page);
  await page.locator("#join").click();
  await page.locator("#score").filter({ hasText: "P1 ·" }).waitFor();

  // Each short tap moves, even if it starts and ends between two ticks.
  for (let i = 0; i < 10; i++) {
    const from = await player.rest();
    await tap(page, i % 2 ? "KeyD" : "KeyA", i % 2 ? "d" : "a", 5);
    await player.changed(from, "x", i % 2 ? 1 : -1);
  }
  // An AZERTY keyboard prints other letters on the same keys.
  let from = await player.rest();
  await tap(page, "KeyA", "q", 150);
  await player.changed(from, "x", -1);

  // Focus loss ends a hold without a key release.
  from = await player.rest();
  await page.keyboard.down("ArrowRight");
  await player.changed(from, "x", 1);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await player.rest();
  await page.keyboard.up("ArrowRight");

  await page.evaluate(() => {
    const pad = { index: 0, connected: true, mapping: "standard", axes: [0, 0], buttons: [] };
    Object.assign(window, { pad });
    navigator.getGamepads = () => [pad as unknown as Gamepad];
  });
  const push = (x: number, y: number) =>
    page.evaluate(axes => Object.assign((window as unknown as { pad: object }).pad, { axes }), [x, y]);
  from = await player.rest();
  await push(-0.9, 0.1);
  await player.changed(from, "x", -1);
  await push(0, 0);
  // A push close to one axis does not drift along the other.
  assert.equal((await player.rest()).z, from.z);

  // A push that began in the editor counts only after the stick returns to its centre.
  await page.locator("#stop").click();
  await push(-0.9, 0);
  await page.locator("#join").click();
  await page.locator("#score").filter({ hasText: "P1 ·" }).waitFor();
  const start = await player.rest();
  assert(Math.abs(start.x - (sample.spawns[0]?.x ?? Number.NaN)) < 0.01, `The player moved to ${start.x}`);
  await push(0, 0);
  await page.waitForTimeout(200);
  await push(-0.9, 0);
  await player.changed(start, "x", -1);
  await push(0, 0);

  await page.locator("#stop").click();

  // Pictures follow the display, not the ticks. The camera starts at an angle, so both directions need a turn.
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    const solo = await open();
    await solo.emulateMedia({ reducedMotion });
    await solo.reload();
    await solo.locator("#notice").filter({ hasText: "Ready" }).waitFor();
    checkPictures(await playPictures(solo), reducedMotion === "reduce");
    await solo.locator("#test").click();
    await solo.locator("#score").filter({ hasText: "gems" }).waitFor();
    await walkOnScreen(solo);
    await solo.close();
  }

  const game = await downloadFrom(await open(), "#exportGame");
  await withGame(await game.path(), async url => {
    const client = await browser.newPage();
    client.on("pageerror", error => errors.push(error.message));
    const guest = follow(client);
    await client.goto(url);
    await client.locator("#score").filter({ hasText: "P1 ·" }).waitFor({ timeout: 60000 });
    let from = await guest.rest();
    await tap(client, "KeyA", "a", 5);
    await guest.changed(from, "x", -1);

    // The pause dialog ends a hold. The key counts again after the dialog closes and a new press.
    from = await guest.rest();
    await client.keyboard.down("ArrowRight");
    await guest.changed(from, "x", 1);
    await client.locator("#pause").click();
    const paused = await guest.rest();
    await tap(client, "KeyA", "a", 150);
    assert.deepEqual(await guest.rest(), paused);
    await client.keyboard.up("ArrowRight");
    await client.locator("#resume").click();
    await client.keyboard.down("ArrowRight");
    await guest.changed(paused, "x", 1);
    await client.keyboard.up("ArrowRight");
    // A key pressed in the same task as Resume counts too. The dialog sends its close event later.
    from = await guest.rest();
    await client.locator("#pause").click();
    await client.evaluate(() => {
      document.getElementById("resume")?.click();
      document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA", key: "a", bubbles: true }));
    });
    await guest.changed(from, "x", -1);
    await client.evaluate(() =>
      document.body.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyA", key: "a", bubbles: true })),
    );
    await walkOnScreen(client);
    await client.close();
  });
}
