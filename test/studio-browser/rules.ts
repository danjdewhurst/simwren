import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { sample } from "../../examples/studio/sample.ts";
import { withGame } from "../studio-export.ts";
import { downloadFrom, type StudioFixture, exportLevel } from "./fixture.ts";

export async function rules({ browser, open }: StudioFixture) {
  async function author(page: Page) {
    await page.locator("#routes").click();
    await page.locator("#routeReport").filter({ hasText: "Spawn 1 · solved" }).waitFor();
    await page.locator("#routes").click();
    await page.locator("#new").click();
    assert(await page.locator("#routeReport").isHidden());
    await page.locator("#startLevel").click();
    const canvas = page.locator("canvas");
    const bounds = await canvas.boundingBox();
    assert(bounds);
    // Two cells north of the first spawn, then two more.
    for (const [dx, dy] of [
      [-40, 31],
      [-22, 2],
    ] as const) {
      await page.locator('[data-tool="asset:crate"]').click();
      await canvas.click({ position: { x: bounds.width / 2 + dx, y: bounds.height / 2 + dy } });
      await page.locator("#role").selectOption("switch");
      await page.locator("#saveObject").click();
    }
    assert.deepEqual(
      (await exportLevel(page)).level.objects.map(({ x, z }) => [x, z]),
      [
        [9, 10],
        [9, 8],
      ],
    );
    // Open Rules while an earlier file read is still in flight.
    await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>("#json");
      const rules = document.querySelector<HTMLButtonElement>("#rules");
      if (!input || !rules) throw new Error("Missing editor controls");
      const files = new DataTransfer();
      files.items.add(new File(["{}"], "late.json"));
      input.files = files.files;
      input.dispatchEvent(new Event("change"));
      rules.click();
    });
    await page.locator("#notice").filter({ hasText: "Workspace changed" }).waitFor();
    const editor = page.getByRole("dialog");
    const click = (name: string) => editor.getByRole("button", { name, exact: true }).click();
    const field = (label: string) => editor.getByLabel(label, { exact: true });
    await click("+ Variable");
    await click("+ Rule");
    await field("Action").selectOption("Add");
    await click("+ Variable");
    for (const [i, name] of ["count", "value1"].entries()) {
      await field("Name").nth(i).fill(name);
      await field("Name").nth(i).blur();
    }
    await field("Amount").fill("");
    await field("Counter").selectOption("value1");
    assert.equal(await field("Counter").inputValue(), "count");
    await field("Amount").fill("1");
    await editor.getByRole("button", { name: "Remove" }).last().click();
    // Simulate engines that preserve the sign of zero in number inputs.
    await field("Initial").evaluate(input => {
      Object.defineProperty(input, "valueAsNumber", { value: -0 });
      input.dispatchEvent(new Event("change"));
    });
    await click("+ Equals");
    assert.equal(await field("Variable").inputValue(), "count");
    await editor.getByRole("button", { name: "Remove" }).first().click();
    await editor.getByRole("button", { name: "Remove" }).last().click();
    assert.match(await editor.innerText(), /Rule 1 uses count/);
    await click("Duplicate");
    await click("Delete");
    for (const z of [10, 8]) {
      if (z === 8) {
        await click("Duplicate");
        await field("Source").selectOption("switch · 9, 8");
        await field("Event").selectOption("On");
        await field("Amount").fill("1");
      }
      await click("Duplicate");
      await field("Event").selectOption("Off");
      assert.match(await editor.locator("[aria-pressed=true]").innerText(), /Off$/);
      await field("Amount").fill("-1");
    }
    await click("+ Rule");
    await click("+ Equals");
    await field("Equals").fill("2");
    await click("Duplicate");
    await field("Source").selectOption("switch · 9, 8");
    await click("Apply rules");
    await page.locator("#undo").click();
    assert.equal((await exportLevel(page)).level.rules, undefined);
    await page.locator("#redo").click();
    const saved = await downloadFrom(page, "#saveProject");
    await page.locator("#json").setInputFiles(await saved.path());
    await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
    const level = (await exportLevel(page)).level;
    assert.equal(level.rules?.handlers.length, 6);
    await page.locator("#logic button").first().click();
    await page.locator("#role").selectOption("objective");
    await page.locator("#saveObject").click();
    assert.match(await page.locator("#notice").innerText(), /Rule 1 needs the switch/);
    // An open change that the editor refused would also stop the playtest below.
    await page.locator("#role").selectOption("switch");
    async function solve(player: Page) {
      await player.locator("#score").filter({ hasText: "Custom rules" }).waitFor();
      await player.keyboard.down("ArrowUp");
      await player.locator("#score").filter({ hasText: "Level complete!" }).waitFor({ timeout: 45000 });
      await player.keyboard.up("ArrowUp");
    }
    await page.locator("#appearance summary").click();
    await page.check("#calendar");
    await page.locator("#test").click();
    await solve(page);
    const log = page.locator("#inspector");
    assert.equal(await log.locator("dd").innerText(), "2");
    assert.match(await log.innerText(), /#6 .*tick .*\n#3 .*tick .*\n#1 /);
    await page.click("#retry");
    await log.getByText("No events yet").waitFor();
    await page.locator("#stop").click();
    assert(await log.isHidden());
    await page.uncheck("#calendar");
    const archive = await downloadFrom(page, "#exportGame");
    await withGame(await archive.path(), async url => {
      assert.equal((await fetch(url + "/rules.js")).status, 404);
      const player = await browser.newPage();
      const counts = new Set<number>();
      let terminal: unknown;
      player.on("websocket", socket =>
        socket.on("framereceived", ({ payload }) => {
          const { state } = JSON.parse(payload.toString());
          if (state?.won) terminal = state.custom;
          else if (state?.custom) counts.add(state.custom.variables.count);
        }),
      );
      await player.goto(url);
      await solve(player);
      assert(counts.has(1));
      assert.deepEqual(terminal, { variables: { count: 2 }, channels: {}, lost: false });
      assert.equal(await player.locator("#inspector").count(), 0);
      await player.locator(".result").filter({ hasText: "Level complete!" }).waitFor();
      await player.getByRole("button", { name: "Play again" }).click();
      // The same match can be won again.
      await player.locator(".result").waitFor({ state: "detached" });
      await solve(player);
      await player.close();
    });
    await page.close();
  }
  await author(await open());
  async function splitRoutes(page: Page) {
    const split = {
      ...sample,
      name: "Split crossing",
      heights: sample.heights.map(row => row.map(() => 0)),
      spawns: [
        { x: 4, z: 8 },
        { x: 12, z: 8 },
      ],
      gems: [{ x: 13, z: 8 }],
      objects: [
        ...Array.from({ length: 15 }, (_, i) => ({
          asset: "crate",
          x: 10,
          z: i + 1,
          ...(i === 7 ? { role: "door", channel: 2 } : {}),
        })),
        { asset: "crate", role: "switch", channel: 2, x: 14, z: 8 },
      ],
    };
    await page.locator("#json").setInputFiles({
      name: "split.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(split)),
    });
    await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
    const report = page.locator("#routeReport");
    await page.locator("#routes").click();
    await report.filter({ hasText: "Spawn 1 · impossible" }).waitFor();
    assert.match(
      await report.innerText(),
      /Locked door · channel 2 at 10, 8\nBlocked · 13, 8\nSpawn 2 · solved/,
    );
    async function outlines() {
      const png = await page.locator("canvas").screenshot();
      return page.evaluate(async data => {
        const image = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
        const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d");
        if (!ctx) throw new Error("Missing 2D context");
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4)
          if (pixels[i] === 255 && pixels[i + 1] === 35 && pixels[i + 2] === 81) count++;
        return count;
      }, png.toString("base64"));
    }
    assert((await outlines()) > 20);
    await page.locator("#new").click();
    assert(await report.isHidden());
    assert.equal(await outlines(), 0);
    const optional = {
      ...split,
      name: "Optional door",
      objects: [{ asset: "crate", role: "door", channel: 8, x: 7, z: 6 }],
    };
    await page.locator("#json").setInputFiles({
      name: "optional.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(optional)),
    });
    await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
    await page.locator("#routes").click();
    await report.filter({ hasText: "Spawn 1 · solved" }).waitFor();
    assert.match(await report.innerText(), /Locked door · channel 8/);
    assert((await outlines()) > 20);
    await page.close();
  }
  await splitRoutes(await open());
  async function events(page: Page) {
    // Two gems north of player 1 and an NPC to the south. No object has a role.
    const camp = {
      ...sample,
      name: "Camp",
      heights: sample.heights.map(row => row.map(() => 0)),
      spawns: [
        { x: 9, z: 12 },
        { x: 14, z: 12 },
      ],
      gems: [
        { x: 9, z: 10 },
        { x: 9, z: 8 },
      ],
      objects: [],
      npc: { x: 9, z: 14, behaviour: "idle", waypoints: [] },
    };
    await page.locator("#json").setInputFiles({
      name: "camp.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(camp)),
    });
    const notice = page.locator("#notice");
    await notice.filter({ hasText: "Level opened" }).waitFor();
    const editor = page.getByRole("dialog");
    const click = (name: string) => editor.getByRole("button", { name, exact: true }).click();
    const field = (label: string) => editor.getByLabel(label, { exact: true });
    const current = editor.locator("[aria-pressed=true]");
    await page.locator("#rules").click();
    await click("+ Rule");
    assert.equal(await field("Source").inputValue(), "All gems");
    assert.equal(await field("Gems").inputValue(), "2");
    assert.equal(await field("Event").count(), 0);
    await field("Source").selectOption("Gems");
    assert.equal(await current.innerText(), "1. Gems · 1");
    await field("Gems").fill("3");
    await click("Apply rules");
    assert(await editor.isVisible());
    await field("Gems").fill("2");
    await field("Gems").blur();
    assert.equal(await field("Source").inputValue(), "All gems");
    assert.equal(await current.innerText(), "1. All gems · 2");
    await click("+ Rule");
    await field("Source").selectOption("Caught by the NPC");
    await field("Outcome").selectOption("loss");
    await click("+ Rule");
    await field("Source").selectOption("Timer");
    await field("Seconds").fill("600");
    await field("Outcome").selectOption("loss");
    await click("Apply rules");
    const win = { on: { gems: 2 }, conditions: [], actions: [{ outcome: "win" }] };
    const lose = (on: object) => ({ on, conditions: [], actions: [{ outcome: "loss" }] });
    assert.deepEqual((await exportLevel(page)).level.rules?.handlers, [
      win,
      lose({ caught: true }),
      lose({ seconds: 600 }),
    ]);
    // A refused change must restore the source that the count selected.
    await page.locator("#rules").click();
    // Every button redraws the fields, so add the variable before the count changes.
    await click("+ Variable");
    assert.equal(await field("Source").inputValue(), "All gems");
    await field("Gems").fill("1");
    await field("Gems").blur();
    await field("Name").fill("1x");
    await field("Source").selectOption("Timer");
    assert.equal(await field("Source").inputValue(), "Gems");
    assert.equal(await current.innerText(), "1. Gems · 1");
    await field("Name").fill("spare");
    await click("Apply rules");
    assert.deepEqual((await exportLevel(page)).level.rules?.handlers[0], { ...win, on: { gems: 1 } });
    await page.locator("#undo").click();
    // The rules need the NPC and both gems.
    await page.locator("#removeNpc").click();
    await notice.filter({ hasText: "Rule 2 needs an NPC" }).waitFor();
    await page.locator('[data-tool="erase"]').click();
    const canvas = page.locator("canvas");
    const bounds = await canvas.boundingBox();
    assert(bounds);
    await canvas.click({ position: { x: bounds.width / 2 - 40, y: bounds.height / 2 + 31 } });
    await notice.filter({ hasText: "Rule 1 needs 2 gems, but the level has 1" }).waitFor();
    assert.equal((await exportLevel(page)).level.gems.length, 2);
    /** Lose to the NPC, start again and win with the gems. */
    async function play(player: Page) {
      const score = player.locator("#score");
      const outcome = (text: string) => player.locator(".result").filter({ hasText: text }).waitFor();
      await score.filter({ hasText: /Custom rules · 0 \/ 2 gems · (10:00|9:\d\d) left/ }).waitFor();
      await player.keyboard.down("ArrowDown");
      await outcome("Level failed");
      await player.keyboard.up("ArrowDown");
      await player.getByRole("button", { name: "Play again" }).click();
      await player.locator(".result").waitFor({ state: "detached" });
      await player.keyboard.down("ArrowUp");
      // The text shows for only 0.4 s, so check each frame.
      await player.waitForFunction(() =>
        document.querySelector("#score")?.textContent?.includes("1 / 2 gems"),
      );
      await outcome("Level complete!");
      await player.keyboard.up("ArrowUp");
    }
    await page.locator("#test").click();
    await play(page);
    assert.match(await page.locator("#inspector").innerText(), /#1 · Gems · 2 · tick/);
    await page.locator("#stop").click();
    const archive = await downloadFrom(page, "#exportGame");
    await withGame(await archive.path(), async url => {
      const player = await browser.newPage();
      player.setDefaultTimeout(60000);
      await player.goto(url);
      await play(player);
      await player.close();
    });
    // The timer ends a match without any input.
    await page.locator("#rules").click();
    await editor.getByRole("button", { name: "3. Timer · 600 s" }).click();
    await field("Seconds").fill("1");
    await click("Apply rules");
    await page.locator("#test").click();
    await page.locator(".result").filter({ hasText: "Level failed" }).waitFor();
    await page.locator("#stop").click();
    await page.close();
  }
  await events(await open());
}
