import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { sample } from "../../examples/studio/sample.ts";
import { puzzle } from "../../examples/studio/two-switch.ts";
import { parseLevel } from "../../src/level3d.ts";
import { gltfFixture } from "../gltf-fixture.ts";
import { withGame } from "../studio-export.ts";
import { downloadFrom, type StudioFixture, trackParticles } from "./fixture.ts";

export async function exportsAndTravel({ browser, open, serve, errors }: StudioFixture) {
  const loss = structuredClone(puzzle);
  const bird = gltfFixture(true).toString("base64");
  loss.assets.push({
    id: "bird",
    color: "#ffffff",
    vertices: [],
    width: 1,
    depth: 0.1,
    height: 1,
    gltf: bird,
  });
  loss.objects.push({ asset: "bird", x: 12, z: 8 });
  const handler = loss.rules?.handlers[0];
  assert(handler);
  handler.actions = [{ outcome: "loss" }];
  const lossPage = await open();
  await lossPage.locator("#json").setInputFiles({
    name: "loss.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(loss)),
  });
  await lossPage.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
  await lossPage.locator("#logic button").last().click();
  await lossPage.locator("#role").selectOption("objective");
  assert.match(await lossPage.locator("#roleHelp").innerText(), /Custom rules/);
  await lossPage.locator("#new").click();
  assert.equal(await lossPage.locator("#levels button").count(), 2);
  const game = await downloadFrom(lossPage, "#exportGame");
  assert.equal(game.suggestedFilename(), "game.tar");
  await withGame(await game.path(), async url => {
    const exported = parseLevel(await (await fetch(url + "/level.json")).json());
    assert.equal(exported.assets.find(a => a.id === "bird")?.gltf, bird);
    const player = await browser.newPage();
    player.on("pageerror", error => errors.push(error.message));
    await player.addInitScript(() => {
      let decoded = false;
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (!decoded) document.body.dataset.early = "yes";
        return send.call(this, data);
      };
      window.createImageBitmap = new Proxy(window.createImageBitmap, {
        async apply(target, receiver, args) {
          const bitmap = await Reflect.apply(target, receiver, args);
          await new Promise(resolve => setTimeout(resolve, 250));
          decoded = true;
          return bitmap;
        },
      });
      window.addEventListener(
        "simwren:draw",
        () => {
          document.body.dataset.decoded = String(decoded);
          document.body.dataset.firstScore = document.querySelector("#score")?.textContent ?? "";
        },
        { once: true },
      );
    });
    let received = false;
    player.on("websocket", socket =>
      socket.on("framereceived", () => {
        received = true;
      }),
    );
    await player.route("**/level.json", async route => {
      if (!received) errors.push("Level requested before a snapshot");
      await route.continue();
    });
    await player.goto(url);
    await player.locator("#score").filter({ hasText: "Custom rules" }).waitFor();
    assert.match((await player.locator("body").getAttribute("data-first-score")) ?? "", /Custom rules/);
    assert.equal(await player.locator("body").getAttribute("data-decoded"), "true");
    assert.equal(await player.locator("body").getAttribute("data-early"), null);
    await player.keyboard.down("ArrowRight");
    await player.locator("#score").filter({ hasText: "Level failed" }).waitFor();
    await player.close();
  });
  // The world keeps moving while a model loads.
  const slow = await serve({
    ...sample,
    assets: loss.assets,
    heights: puzzle.heights,
    objects: [{ asset: "bird", x: 3, z: 3 }],
    npc: { x: 4, z: 6, behaviour: "patrol", waypoints: [{ x: 16, z: 6 }] },
  });
  const slowEditor = await open(slow.port);
  const slowGame = await downloadFrom(slowEditor, "#exportGame");
  await withGame(await slowGame.path(), async url => {
    const player = await browser.newPage({ viewport: { width: 320, height: 240 } });
    player.setDefaultTimeout(60000);
    player.on("pageerror", error => errors.push(error.message));
    await player.addInitScript(() => {
      const held = new Promise<void>(resolve => Object.assign(window, { finishLoad: resolve }));
      window.createImageBitmap = new Proxy(window.createImageBitmap, {
        async apply(target, receiver, args) {
          document.body.dataset.loading = "yes";
          await held;
          return Reflect.apply(target, receiver, args);
        },
      });
    });
    await player.goto(url);
    await player.locator("body[data-loading]").waitFor({ state: "attached" });
    await player.evaluate(async () => {
      const { Scene } = await import("three");
      const places = new Set<number>();
      const original = Scene.prototype.onBeforeRender;
      Scene.prototype.onBeforeRender = function (...args) {
        // The NPC is the first group with two boot groups inside it.
        const npc = this.children.find(
          node =>
            node.children.filter(child => child.type === "Group" && child.children.length === 1).length === 2,
        );
        if (npc) places.add(npc.position.x);
        document.body.dataset.places = String(places.size);
        original.apply(this, args);
      };
    });
    await player.waitForFunction(() => Number(document.body.dataset.places) >= 3);
    // The score waits for the model.
    assert.doesNotMatch(await player.locator("#score").innerText(), /gems/);
    await player.evaluate(() => (window as unknown as { finishLoad: () => void }).finishLoad());
    await player.locator("#score").filter({ hasText: "gems" }).waitFor();
    await player.close();
  });
  await slowEditor.close();
  await lossPage.locator("#levels button").first().click();
  await lossPage.locator("#test").click();
  await lossPage.locator("#score").filter({ hasText: "Custom rules" }).waitFor();
  await lossPage.keyboard.down("ArrowRight");
  await lossPage.locator("#score").filter({ hasText: "Level failed" }).waitFor();
  await lossPage.close();
  // The centre of this flat island is (10,8), directly above P1.
  const linked = await serve({
    ...sample,
    name: "Landing",
    assets: loss.assets,
    objects: [{ asset: "bird", x: 3, z: 3 }],
    heights: puzzle.heights,
    spawns: [
      { x: 10, z: 12 },
      { x: 11, z: 12 },
    ],
    gems: [{ x: 10, z: 10 }],
  });
  const editor = await open(linked.port);
  await editor.click("#copyLevel");
  await editor.click("#startLevel");
  await editor.click("#appearance summary");
  await editor.selectOption("#fog", "dusk");
  await editor.selectOption("#particles", "fireflies");
  await editor.click("#appearance summary");
  await editor.click("canvas");
  await editor.selectOption("#arrival", "1");
  await editor.click("#setExit");
  await editor.locator("#notice").filter({ hasText: "Team exit saved" }).waitFor();
  async function cross(page: Page) {
    const score = page.locator("#score");
    await score.filter({ hasText: "Landing copy" }).waitFor();
    const sky = () => page.locator("canvas").evaluate(canvas => canvas.style.background);
    await trackParticles(page);
    const dusk = await sky();
    assert.match(dusk, /255, 188, 150/);
    await page.keyboard.down("ArrowUp");
    await score.filter({ hasText: "Landing ·" }).waitFor();
    assert.notEqual(await sky(), dusk);
    assert.equal(await page.locator("body").getAttribute("data-released"), "1");
    await page.keyboard.up("ArrowUp");
    await page.evaluate(async () => {
      const { Scene } = await import("three");
      const original = Scene.prototype.onBeforeRender;
      Scene.prototype.onBeforeRender = function (...args) {
        if (this.fog) {
          document.body.dataset.firstDusk = this.children.some(child => child.visible && child.userData.cell)
            ? "flags"
            : "play";
          Scene.prototype.onBeforeRender = original;
        }
        original.apply(this, args);
      };
    });
    await page.click("#restart");
    await score.filter({ hasText: "Landing copy" }).waitFor();
    assert.equal(await sky(), dusk);
    await page.waitForFunction(() => !!document.body.dataset.firstDusk);
    assert.equal(await page.locator("body").getAttribute("data-first-dusk"), "play");
  }
  await editor.click("#test");
  await cross(editor);
  await editor.click("#stop");
  await editor.fill("#name", "W".repeat(64));
  await editor.locator("#name").blur();
  await editor.setViewportSize({ width: 390, height: 844 });
  await editor.click("#test");
  await editor
    .locator("#score")
    .filter({ hasText: "W".repeat(64) })
    .waitFor();
  for (const id of ["retry", "restart", "stop"]) {
    const rect = await editor.locator("#" + id).boundingBox();
    assert(rect && rect.x >= 0 && rect.x + rect.width <= 390);
  }
  await editor.click("#stop");
  await editor.setViewportSize({ width: 1100, height: 800 });
  await editor.fill("#name", "Landing copy");
  await editor.locator("#name").blur();
  // Only the destination uses the model. A shared model would stay in the viewport cache.
  const localProject = await downloadFrom(editor, "#saveProject");
  const course = JSON.parse(await readFile(await localProject.path(), "utf8"));
  course.levels.find((l: { id: string }) => l.id === course.start).objects = [];
  await editor.locator("#json").setInputFiles({
    name: "gates.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(course)),
  });
  await editor.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
  const archive = await downloadFrom(editor, "#exportGame");
  await withGame(await archive.path(), async url => {
    const player = await browser.newPage();
    player.on("pageerror", error => errors.push(error.message));
    await player.addInitScript(() => {
      let decoding = false;
      let decodes = 0;
      window.createImageBitmap = new Proxy(window.createImageBitmap, {
        async apply(target, receiver, args) {
          decoding = true;
          await new Promise(resolve => setTimeout(resolve, 250));
          const result = await Reflect.apply(target, receiver, args);
          decoding = false;
          document.body.dataset.decodes = String(++decodes);
          return result;
        },
      });
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (decoding) document.body.dataset.early = "yes";
        return send.call(this, data);
      };
    });
    await player.goto(url);
    await cross(player);
    assert(Number(await player.locator("body").getAttribute("data-decodes")) >= 1);
    assert.equal(await player.locator("body").getAttribute("data-early"), null);
    await player.close();
  });
  await editor.close();
}
