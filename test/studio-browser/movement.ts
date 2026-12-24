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
  /** Wait until the player stands still, so an earlier step cannot count for the next check. */
  async function rest() {
    for (let i = 0, last = position(); i < 50; i++) {
      await page.waitForTimeout(200);
      const now = position();
      if (now.x === last.x && now.z === last.z) return now;
      last = now;
    }
    throw new Error("The player keeps moving");
  }
  async function changed(from: { x: number; z: number }, axis: "x" | "z", sign: 1 | -1) {
    for (let i = 0; i < 100; i++) {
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
    await client.close();
  });
}
