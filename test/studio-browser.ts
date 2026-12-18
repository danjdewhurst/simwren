import { validateGLTF } from "../src/gltf.ts";
import { WebSocket as PeerSocket } from "ws";
import { inspectLayout, runLayout, seeds } from "./layout-corpus.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { chromium, type Page } from "playwright-core";
import { crossroads, sample } from "../examples/studio/sample.ts";
import { createStudioHost } from "../examples/studio/serve.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { compileLevel, parseLevel } from "../src/level3d.ts";
import { gltfFixture } from "./gltf-fixture.ts";
import { withGame } from "./studio-export.ts";

async function exportLevel(page: Page) {
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "level.json");
  const bytes = await readFile(await file.path());
  return { bytes, level: parseLevel(JSON.parse(bytes.toString())) };
}

const { server, sockets } = createStudioHost();
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? process.env.CHROME_PATH,
  args: ["--enable-unsafe-swiftshader"],
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const errors: string[] = [];
  async function open(port: number) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    page.setDefaultTimeout(60000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.goto(`http://127.0.0.1:${port}`);
    await page.locator("#notice").filter({ hasText: "Ready" }).waitFor();
    return page;
  }
  async function draftChecks(port: number) {
    const context = await browser.newContext();
    const editor = await context.newPage();
    editor.on("pageerror", error => errors.push(error.message));
    await editor.goto(`http://127.0.0.1:${port}`);
    await editor.locator("#notice").filter({ hasText: "Ready" }).waitFor();
    const other = await editor.context().newPage();
    await other.goto(editor.url());
    await other.locator("#draft").filter({ hasText: "Autosave ready" }).waitFor();
    const status = (text: string) =>
      editor.locator("#draft").filter({ hasText: text }).waitFor({ timeout: 10000 });
    const rename = async (page: Page, name: string) => {
      await page.locator("#name").fill(name);
      await page.locator("#name").blur();
    };
    const snapshot = () => editor.evaluate(() => JSON.stringify(localStorage));
    // A delayed save from the previous session must not win after reset.
    const key = await editor.evaluate(async () => {
      const project = await (await fetch("/project.json")).json();
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(project)));
      return (
        "simwren.studio." + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("")
      );
    });
    await other.evaluate(
      key =>
        new Promise<void>(ready => {
          void navigator.locks.request(
            key,
            () =>
              new Promise<void>(release => {
                window.addEventListener("release", () => release(), { once: true });
                ready();
              }),
          );
        }),
      key,
    );
    await rename(editor, "Stale edit");
    await status("Saving draft");
    await editor.locator("#reset").click();
    await editor.locator("#notice").filter({ hasText: "Hosted project restored" }).waitFor();
    await rename(editor, "New edit");
    await other.evaluate(() => {
      window.dispatchEvent(new Event("release"));
    });
    await status("Draft saved");
    await editor.reload();
    await status("Autosave paused");
    await editor.locator("#recover").click();
    assert.equal(await editor.locator("#name").inputValue(), "New edit");
    await editor.evaluate(() => localStorage.clear());
    await editor.reload();
    await status("Autosave ready");
    await other.reload();
    await other.locator("#draft").filter({ hasText: "Autosave ready" }).waitFor();

    await editor.locator("#copyLevel").click();
    await rename(editor, "First draft");
    await status("Draft saved");
    await other.locator("#draft").filter({ hasText: "another tab" }).waitFor();
    const original = await snapshot();
    await rename(other, "Conflict");
    assert.equal((await exportLevel(other)).level.name, "Conflict");
    assert.equal(await snapshot(), original);
    await other.close();
    await editor.reload();
    await status("Autosave paused");
    assert.equal(await editor.locator("#name").inputValue(), sample.name);
    await editor.locator("#recover").click();
    assert.equal(await editor.locator("#name").inputValue(), "First draft");
    assert.equal(await editor.locator("#levels button").count(), 2);

    // Reject writes both before the lock runs and at atomic replacement.
    for (const fault of ["interrupt", "quota"]) {
      await editor.evaluate(fault => {
        if (fault === "interrupt")
          Object.defineProperty(navigator.locks, "request", {
            configurable: true,
            value: () => Promise.reject(new Error("Interrupted")),
          });
        else
          Storage.prototype.setItem = () => {
            throw new DOMException("Full", "QuotaExceededError");
          };
      }, fault);
      await rename(editor, fault);
      await status("Autosave failed");
      assert.equal(await snapshot(), original);
      const download = editor.waitForEvent("download");
      await editor.locator("#saveProject").click();
      assert.equal(JSON.parse(await readFile(await (await download).path(), "utf8")).levels[1].name, fault);
      await editor.reload();
      await status("Autosave paused");
      await editor.locator("#recover").click();
      assert.equal(await editor.locator("#name").inputValue(), "First draft");
    }
    await rename(editor, "Manual export");
    const download = editor.waitForEvent("download");
    await editor.locator("#saveProject").click();
    const buffer = await readFile(await (await download).path());
    await status("Download copy saved");
    await editor
      .locator("#json")
      .setInputFiles({ name: "project.json", mimeType: "application/json", buffer });
    await status("Autosave ready");
    const copy = editor.waitForEvent("download");
    await editor.locator("#saveProject").click();
    await copy;
    await status("Download copy saved");
    await editor.locator("#levels button").last().click();
    await status("Download copy saved");
    await editor.reload();
    await status("Imported project · Download copy");
    await editor.locator("#recover").click();
    assert.equal(await editor.locator("#name").inputValue(), "Manual export");
    await rename(editor, "Imported edit");
    await status("Draft saved");
    assert.equal(await editor.evaluate(() => localStorage.length), 2);
    await editor.reload();
    await status("Imported project");
    await editor.locator("#recover").click();
    assert.equal(await editor.locator("#name").inputValue(), "Imported edit");
    await editor.reload();
    await status("Imported project");
    await editor.locator("#discard").click();
    await status("Download copy · Autosave paused");
    assert.equal(await editor.evaluate(() => localStorage.length), 1);
    await editor.evaluate(() => localStorage.setItem(String(localStorage.key(0)), "{"));
    await editor.reload();
    await status("Unreadable draft");
    assert(await editor.locator("#recover").isHidden());
    assert.equal((await exportLevel(editor)).level.name, sample.name);
    await editor.locator("#discard").click();
    await status("Draft discarded");
    assert.equal(await editor.evaluate(() => localStorage.length), 0);
    // Simulate a replacement before its storage event reaches this tab.
    await rename(editor, "Local change");
    await status("Draft saved");
    await editor.reload();
    await status("Autosave paused");
    await editor.evaluate(() => localStorage.setItem(String(localStorage.key(0)), "new revision"));
    await editor.locator("#discard").click();
    await status("another tab");
    assert.equal(
      await editor.evaluate(() => localStorage.getItem(String(localStorage.key(0)))),
      "new revision",
    );
    await editor.addInitScript(() =>
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("Denied", "SecurityError");
        },
      }),
    );
    await editor.reload();
    await status("Autosave failed");
    await rename(editor, "No storage");
    assert.equal((await exportLevel(editor)).level.name, "No storage");
    await context.close();
  }
  {
    const editor = await open(address.port);
    async function savedProject() {
      const pending = editor.waitForEvent("download");
      await editor.click("#saveProject");
      return JSON.parse(await readFile(await (await pending).path(), "utf8"));
    }
    const original = await savedProject();
    await editor.click("#layouts");
    await editor.fill("#budget", "6");
    await editor.click("#generate");
    assert.match(await editor.innerText("#layoutError"), /Seed 42.*encounter/);
    await editor.fill("#budget", "2");
    for (const seed of seeds) {
      if (!(await editor.isVisible("#generate"))) await editor.click("#layouts");
      await editor.fill("#layoutSeed", String(seed));
      await editor.click("#generate");
      const notice = await editor.innerText("#notice");
      const chromeMs = Number(/([0-9.]+) ms/.exec(notice)?.[1]);
      assert(Number.isFinite(chromeMs), notice);
      const { level } = await exportLevel(editor);
      const { result, ms } = runLayout(seed);
      const { hash, commands } = inspectLayout(result.level);
      assert.equal(inspectLayout(level).hash, hash);
      const won = await editor.evaluate(
        async ({ level, commands }) => {
          const path = "/game.js";
          const { createGame } = (await import(path)) as typeof import("../examples/studio/game.ts");
          const game = createGame(level, true);
          let state = game.initial();
          for (const move of commands) state = game.step(state, [move, null]);
          return state.won;
        },
        { level, commands },
      );
      assert(won);
      console.log({ seed, hash, won, chromeMs, nodeMs: ms, ticks: commands.length });
    }
    await editor.click("#test");
    await editor.click("#stop");
    const generated = await savedProject();
    assert.equal(generated.levels.length, 1 + seeds.length);
    assert.equal(generated.start, original.start);
    assert.deepEqual(generated.levels[0], original.levels[0]);
    await editor.fill("#name", "Old fort");
    await editor.locator("#name").blur();
    assert.equal((await exportLevel(editor)).level.layoutSeed, seeds.at(-1));
    await editor.click("#layouts");
    await editor.fill("#layoutSeed", "1");
    await editor.click("#cancelLayout");
    await editor.click("#layouts");
    assert.equal(await editor.inputValue("#layoutSeed"), String(seeds.at(-1)));
    await editor.click("#cancelLayout");
    await editor.click("#undo");
    await editor.click("#undo");
    assert.equal(await editor.inputValue("#name"), "Expedition · " + seeds.at(-2));
    const undone = await savedProject();
    assert.deepEqual(undone.levels, generated.levels.slice(0, -1));
    assert.equal(undone.start, original.start);
    for (let i = undone.levels.length; i < 16; i++) await editor.click("#copyLevel");
    await editor.click("#layouts");
    assert.equal(await editor.inputValue("#layoutSeed"), String(seeds.at(-2)));
    assert(await editor.isDisabled("#generate"));
    assert.match(await editor.innerText("#layoutError"), /Project full/);
    await editor.close();
  }
  await draftChecks(address.port);
  {
    const editor = await open(address.port);
    await editor.evaluate(async () => {
      const path = "/player-ui.js";
      const { playerUI }: typeof import("../examples/studio/player-ui.ts") = await import(path);
      const root = document.createElement("div");
      root.id = "tap-test";
      root.style.cssText = "position:fixed;inset:0;z-index:9999;background:white";
      document.body.append(root);
      const draw = playerUI(root, () => {
        root.dataset.chosen = "yes";
      });
      function render(gem: boolean) {
        draw(
          "sample",
          [
            {
              layout: "Dialogue",
              text: "Test",
              page: "",
              when: "",
              buttons: [{ label: "Choose", page: "start", item: "" }],
            },
            { layout: "HUD", text: "You found a gem", page: "", when: "gems", buttons: [] },
          ],
          { personal: { page: "start", item: "" }, collected: [gem] },
        );
      }
      render(false);
      root.onpointerdown = () => render(true);
    });
    const probe = editor.locator("#tap-test");
    await probe.getByText("Choose").click();
    assert.equal(await probe.getAttribute("data-chosen"), "yes");
    await probe.evaluate(el => el.remove());
    await editor.click("#interface");
    const dialog = editor.locator("#panelEditor");
    await dialog.getByLabel("Text", { exact: true }).fill("Choose a reward · {gems}");
    await dialog.getByText("Phone", { exact: true }).click();
    const lantern = dialog.getByText("Take a lantern", { exact: true });
    const map = dialog.getByText("Take a map", { exact: true });
    const top = async (locator: typeof map) => locator.evaluate(el => el.getBoundingClientRect().top);
    assert((await top(map)) > (await top(lantern)));
    await dialog.getByText("Desktop", { exact: true }).click();
    assert.equal(await top(map), await top(lantern));
    const list = dialog.getByLabel("Panel", { exact: true });
    await list.focus();
    await list.press("ArrowUp");
    assert(await list.evaluate(el => el === document.activeElement));
    await list.press("ArrowDown");
    await editor.setViewportSize({ width: 768, height: 870 });
    assert.equal(await top(map), await top(lantern));
    await editor.setViewportSize({ width: 1100, height: 800 });
    await map.hover();
    await editor.mouse.down();
    await dialog.getByLabel("Text", { exact: true }).evaluate(el => {
      (el as HTMLInputElement).value = "Choose a reward · {gems}!";
      el.dispatchEvent(new Event("input"));
    });
    await editor.mouse.up();
    await dialog.getByText("Trail map", { exact: false }).first().waitFor();
    await dialog.getByText("Apply", { exact: true }).click();
    await editor.click("#test");
    const ui = editor.locator("#playerUI");
    await ui.getByText("Talk to the ranger").press("Enter");
    await ui.getByText("Choose a reward · 0").waitFor();
    await editor.waitForFunction(() => document.activeElement?.textContent === "Take a lantern");
    await editor.keyboard.press("Tab");
    await editor.keyboard.press("Enter");
    await ui.getByText("Trail map").waitFor();
    await editor.click("#stop");
    const download = editor.waitForEvent("download");
    await editor.click("#exportGame");
    await withGame(await (await download).path(), async url => {
      const phone = await browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true });
      phone.on("pageerror", e => errors.push(e.message));
      await phone.goto(url);
      await phone.getByText("Talk to the ranger").tap();
      const gift = phone.getByText("Take a lantern");
      await gift.waitFor();
      assert(await gift.evaluate(el => el.clientHeight >= 44 && document.body.scrollWidth <= innerWidth));
      await gift.tap();
      await phone.getByText("Brass lantern").waitFor();
      await phone.getByText("Panels", { exact: true }).tap();
      assert(await phone.getByText("Brass lantern").isHidden());
      await phone.close();
    });
    await editor.close();
  }
  async function trackParticles(page: Page) {
    await page.evaluate(async () => {
      const { InstancedMesh } = await import("three");
      const original = InstancedMesh.prototype.dispose;
      document.body.dataset.released = "0";
      InstancedMesh.prototype.dispose = function () {
        document.body.dataset.released = String(Number(document.body.dataset.released) + 1);
        return original.call(this);
      };
    });
  }
  const look = await open(address.port);
  const usage = look.locator("#usageReport");
  assert(await usage.isHidden());
  await look.click("#usage");
  assert.match(await usage.innerText(), /models in this level/);
  await look.click("#usage");
  assert(await usage.isHidden());
  await look.locator("#appearance summary").click();
  await look.fill("#width", "1.4");
  const settings = { sun: "south", shadows: "low", fog: "mist", particles: "snow" };
  for (const [key, value] of Object.entries(settings)) await look.selectOption("#" + key, value);
  assert.equal(await look.inputValue("#width"), "1.4");
  await look.check("#reduced");
  assert(await look.locator("#particles").isDisabled());
  assert.deepEqual((await exportLevel(look)).level.appearance, { ...settings, reduced: true });
  await look.locator("#reduced").press("Control+z");
  assert.equal(await look.locator("#reduced").isChecked(), false);
  assert.equal(await look.inputValue("#width"), "1.4");
  await look.locator("#reduced").press("Control+Shift+z");
  assert(await look.isChecked("#reduced"));
  assert.equal(await look.inputValue("#width"), "1.4");
  await look.locator("#reduced").press("Control+z");
  await look.click("#test");
  await look.locator("#score").filter({ hasText: /./ }).waitFor();
  const draws = await look.evaluate(async () => {
    const gl = document.querySelector("canvas")?.getContext("webgl2");
    if (!gl) throw new Error("Missing WebGL");
    const clear = gl.clear;
    let count = 0;
    gl.clear = mask => {
      if (!gl.getParameter(gl.FRAMEBUFFER_BINDING) && mask & gl.COLOR_BUFFER_BIT) count++;
      clear.call(gl, mask);
    };
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    try {
      await frame();
      const frames = [];
      for (let i = 0; i < 10; i++) {
        count = 0;
        await frame();
        frames.push(count);
      }
      return frames;
    } finally {
      gl.clear = clear;
    }
  });
  assert.deepEqual(draws, Array(10).fill(1));
  await look.click("#stop");
  await trackParticles(look);
  await look.click("#resetAppearance");
  assert.equal(await look.locator("body").getAttribute("data-released"), "1");
  assert.equal((await exportLevel(look)).level.appearance, undefined);
  await look.check("#calendar");
  await look.locator("#calendar").press("Control+z");
  assert(!(await look.isChecked("#calendar")));
  await look.locator("#calendar").press("Control+Shift+z");
  assert(await look.isChecked("#calendar"));
  await look.fill("#ticksPerDay", "12");
  await look.locator("#ticksPerDay").press("Tab");
  await look.check("#reduced");
  assert.equal((await exportLevel(look)).level.environment?.ticksPerDay, 12);
  await look.click("#test");
  await look
    .locator("#score")
    .filter({ hasText: /summer/ })
    .waitFor();
  await look.click("#stop");
  await look.click("#resetAppearance");
  assert.equal((await exportLevel(look)).level.environment, undefined);
  await look.close();
  {
    const editor = await open(address.port);
    const canvas = editor.locator("canvas");
    const bounds = await canvas.boundingBox();
    assert(bounds);
    await editor.locator('[data-tool="npc"]').click();
    await canvas.click();
    await editor.locator('[data-tool="waypoint"]').click();
    await canvas.click({ position: { x: bounds.width / 2 + 60, y: bounds.height / 2 } });
    assert.equal((await exportLevel(editor)).level.npc?.waypoints.length, 1);
    await editor.locator('[data-tool="stop:0"]').click();
    assert.equal(await editor.locator('[data-tool="stop:0"]').getAttribute("aria-pressed"), "true");
    await canvas.click();
    const moved = (await exportLevel(editor)).level.npc;
    assert(moved);
    assert.deepEqual(moved.waypoints, [{ x: moved.x, z: moved.z }]);
    await editor.getByRole("button", { name: "Remove waypoint 1" }).click();
    await editor.locator("#behaviour").selectOption("chase");
    assert.equal((await exportLevel(editor)).level.npc?.behaviour, "chase");
    await editor.locator("#behaviour").selectOption("tree");
    await editor.locator("#logic button").first().click();
    await editor.fill("#group", "draft");
    const sight = editor.locator("#tree").getByLabel(/Sight ·/);
    await editor.click("#routes");
    await editor.locator("#routeReport").filter({ hasText: "Spawn 1" }).waitFor();
    await sight.fill("20");
    await sight.press("Tab");
    assert(await editor.locator("#routeReport").isHidden());
    await editor.click("#undo");
    assert.equal(await sight.inputValue(), "8");
    assert.equal(await editor.inputValue("#group"), "draft");
    await editor.click("#redo");
    assert.equal(await sight.inputValue(), "20");
    await editor
      .locator("#tree")
      .getByLabel(/Player 1/)
      .selectOption("blue");
    assert.equal(await editor.inputValue("#group"), "draft");
    await editor.locator("#tree").getByLabel("Score change").last().fill("3");
    await editor.locator("#tree").getByText("＋ Branch").click();
    const tree = (await exportLevel(editor)).level.npc?.tree;
    assert.equal(tree?.factions[0], "blue");
    assert.equal(tree?.branches.length, 4);
    assert.equal(tree?.branches[2]?.change, 3);
    assert.equal(
      await editor.evaluate(async () => {
        const path = "/behaviour-panel.js";
        const { defaultTree, showTree }: typeof import("../examples/studio/behaviour-panel.ts") =
          await import(path);
        const panel = document.createElement("div");
        let saved = defaultTree();
        showTree(panel, saved, next => {
          if (next.branches.length > 3) return false;
          saved = next;
          return true;
        });
        function click(text: string) {
          Array.from(panel.querySelectorAll("button"))
            .find(b => b.textContent === text)
            ?.click();
        }
        click("＋ Branch");
        click("Delete");
        return saved.branches.length;
      }),
      2,
    );
    await editor.click("#test");
    await editor
      .locator("#score")
      .filter({ hasText: /NPC branch .*Target/ })
      .waitFor();
    await editor.click("#stop");
    await editor.locator("#removeNpc").click();
    assert.equal((await exportLevel(editor)).level.npc, undefined);
    await editor.close();
  }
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
    const saved = page.waitForEvent("download");
    await page.locator("#saveProject").click();
    await page.locator("#json").setInputFiles(await (await saved).path());
    await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
    const level = (await exportLevel(page)).level;
    assert.equal(level.rules?.handlers.length, 6);
    await page.locator("#logic button").first().click();
    await page.locator("#role").selectOption("objective");
    await page.locator("#saveObject").click();
    assert.match(await page.locator("#notice").innerText(), /Rule 1 needs the switch/);
    async function solve(player: Page) {
      await player.locator("#score").filter({ hasText: "Custom rules" }).waitFor();
      await player.keyboard.down("ArrowUp");
      await player.locator("#score").filter({ hasText: "Level complete!" }).waitFor({ timeout: 12000 });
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
    const archive = page.waitForEvent("download");
    await page.locator("#exportGame").click();
    await withGame(await (await archive).path(), async url => {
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
      await player.close();
    });
    await page.close();
  }
  await author(await open(address.port));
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
  await splitRoutes(await open(address.port));
  {
    const editor = await open(address.port);
    const pair = {
      ...sample,
      heights: sample.heights.map(row => row.map(() => 0)),
      objects: [
        { asset: "crate", role: "dynamic", group: "pair", x: 10, z: 8 },
        { asset: "crate", group: "pair", x: 12, z: 8 },
      ],
    };
    const load = (buffer: Buffer) =>
      editor.locator("#json").setInputFiles({ name: "joint.json", mimeType: "application/json", buffer });
    await load(Buffer.from(JSON.stringify(pair)));
    await editor.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
    const body = () => editor.locator("#logic button").first().click();
    await body();
    await editor.selectOption("#joint", "hinge");
    await editor.selectOption("#anchor", "2,0");
    await editor.fill("#limit", "50");
    await editor.fill("#breakImpulse", "4");
    await editor.click("#saveObject");
    await editor.fill("#prefabName", "Arm");
    await editor.click("#savePrefab");
    await editor.click("#duplicate");
    const canvas = editor.locator("canvas");
    const bounds = await canvas.boundingBox();
    assert(bounds);
    const place = () => canvas.click({ position: { x: bounds.width / 2 - 72, y: bounds.height / 2 + 40 } });
    await place();
    const saved = await exportLevel(editor);
    assert.equal(saved.level.objects.length, 4);
    assert.equal(saved.level.objects[2]?.joint, "hinge");
    await editor.click('[data-tool="erase"]');
    await place();
    assert.equal((await exportLevel(editor)).level.objects.length, 2);
    await editor.click("#undo");
    assert.deepEqual((await exportLevel(editor)).level, saved.level);
    await editor.click("#new");
    await load(saved.bytes);
    await body();
    assert.equal(await editor.inputValue("#anchor"), "2,0");
    assert.equal(await editor.inputValue("#limit"), "50");
    assert.equal(await editor.inputValue("#breakImpulse"), "4");
    await editor.close();
  }
  const prefabs = await open(address.port);
  const inspectSwitch = () => prefabs.locator("#logic button").first().click();
  await inspectSwitch();
  await prefabs.fill("#prefabName", "Gate");
  await prefabs.click("#savePrefab");
  await prefabs.click("#copyLevel");
  await inspectSwitch();
  await prefabs.fill("#scale", "0.75");
  await prefabs.click("#saveObject");
  await prefabs.locator("#levels button").first().click();
  await inspectSwitch();
  await prefabs.fill("#scale", "0.5");
  await prefabs.selectOption("#channel", "3");
  await prefabs.click("#updatePrefab");
  const switchScale = async () =>
    (await exportLevel(prefabs)).level.objects.find(p => p.role === "switch")?.scale;
  async function checkBoth(channel: number, scale?: number) {
    for (const i of [1, 0]) {
      await prefabs.locator("#levels button").nth(i).click();
      const item = (await exportLevel(prefabs)).level.objects.find(p => p.role === "switch");
      assert.equal(item?.channel, channel);
      assert.equal(item?.scale, i === 1 ? 0.75 : scale);
    }
  }
  await checkBoth(3, 0.5);
  await prefabs.click("#undo");
  await checkBoth(1);
  await inspectSwitch();
  await prefabs.click("#saveObject");
  await prefabs.click("#updatePrefab");
  assert(await prefabs.isEnabled("#redo"));
  await prefabs.click("#redo");
  await checkBoth(3, 0.5);
  const download = prefabs.waitForEvent("download");
  await prefabs.click("#saveProject");
  const buffer = await readFile(await (await download).path());
  await prefabs.click("#deleteLevel");
  await prefabs
    .locator("#json")
    .setInputFiles({ name: "project.json", mimeType: "application/json", buffer });
  await prefabs.locator("#levels button").nth(1).click();
  assert.equal(await switchScale(), 0.75);
  await inspectSwitch();
  assert.match(await prefabs.innerText("#prefabInfo"), /Gate.*scale/);
  await prefabs.click("#resetMember");
  assert.equal(await switchScale(), 0.5);
  await prefabs.click("#detach");
  assert(await prefabs.isVisible("#savePrefab"));
  await prefabs.close();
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
  const lossPage = await open(address.port);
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
  const gameDownload = lossPage.waitForEvent("download");
  await lossPage.locator("#exportGame").click();
  const game = await gameDownload;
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
  await lossPage.locator("#levels button").first().click();
  await lossPage.locator("#test").click();
  await lossPage.locator("#score").filter({ hasText: "Custom rules" }).waitFor();
  await lossPage.keyboard.down("ArrowRight");
  await lossPage.locator("#score").filter({ hasText: "Level failed" }).waitFor();
  await lossPage.close();
  // The centre of this flat island is (10,8), directly above P1.
  const linked = createStudioHost({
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
  linked.server.listen(0, "127.0.0.1");
  await once(linked.server, "listening");
  try {
    const bound = linked.server.address();
    assert(bound && typeof bound === "object");
    const editor = await open(bound.port);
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
            document.body.dataset.firstDusk = this.children.some(
              child => child.visible && child.userData.cell,
            )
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
    const localProject = editor.waitForEvent("download");
    await editor.click("#saveProject");
    const course = JSON.parse(await readFile(await (await localProject).path(), "utf8"));
    course.levels.find((l: { id: string }) => l.id === course.start).objects = [];
    await editor.locator("#json").setInputFiles({
      name: "gates.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(course)),
    });
    await editor.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
    const archive = editor.waitForEvent("download");
    await editor.click("#exportGame");
    await withGame(await (await archive).path(), async url => {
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
  } finally {
    linked.sockets.close();
    linked.server.close();
  }
  const page = await open(address.port);
  {
    const editor = await open(address.port);
    await editor.setViewportSize({ width: 1280, height: 860 });
    const review = editor.locator("#assetReview");
    const initial = (await exportLevel(editor)).level;
    await editor.click("#generateAsset");
    await review.getByText("Cancel").click();
    assert.deepEqual((await exportLevel(editor)).level, initial);
    await editor.click("#generateAsset");
    await review.locator("img").waitFor();
    const first = await review.locator("img").getAttribute("src");
    assert(first?.startsWith("data:image/png"));
    await review.locator("select").selectOption("#345394");
    await review.locator("#reduceMesh").uncheck();
    await review.locator("#reduceTexture").uncheck();
    await review.locator("output").filter({ hasText: "256 × 256 → 256 × 256" }).waitFor();
    assert.match(await review.locator("output").innerText(), /1344 → 1344/);
    assert.notEqual(await review.locator("img").getAttribute("src"), first);
    await review.locator("#reduceMesh").check();
    await review.locator("#reduceTexture").check();
    await review.locator("output").filter({ hasText: "256 × 256 → 64 × 64" }).waitFor();
    if (process.env.ASSET_SCREENSHOT) await editor.screenshot({ path: "docs/assets/asset-review-after.png" });
    await editor.click("#approveAsset");
    const asset = (await exportLevel(editor)).level.assets.at(-1);
    assert.equal(asset?.id, "vase1");
    assert(asset?.gltf);
    assert.equal(validateGLTF(asset.gltf), 336);
    const bytes = Buffer.from(asset.gltf, "base64");
    const png = bytes.indexOf(Buffer.from("89504e470d0a1a0a", "hex"));
    assert(png > 0);
    assert.equal(bytes.readUInt32BE(png + 16), 64);
    assert.equal(bytes.readUInt32BE(png + 20), 64);
    await editor.click("#undo");
    await editor.click("#generateAsset");
    await review.locator("summary").click();
    const profile = (data: unknown) =>
      review.getByLabel("Profile JSON").setInputFiles({
        name: "design.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(data)),
      });
    await profile({});
    await review.getByText(/Invalid profile/).waitFor();
    assert(await editor.isDisabled("#approveAsset"));
    await profile({
      source: "Studio test",
      token: "unused-fixture-field",
      permissions: "Test use only",
      profile: [
        [0, 0],
        [0.4, 0],
        [0.6, 0.4],
        [0.55, 0.4],
        [0, 0.1],
      ],
    });
    await review.getByText(/Declared permissions · Test use only/).waitFor();
    await review.locator("output").filter({ hasText: "384 → 96" }).waitFor();
    await review.getByLabel("Profile JSON").dispatchEvent("cancel", { bubbles: true });
    assert(await review.isVisible());
    // The approved bowl is 0.5 units tall after import. The unscaled bowl appears too flat.
    const silhouette = await review.locator("img").evaluate(node => {
      const img = node as HTMLImageElement;
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No canvas context");
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let first = canvas.height,
        last = 0;
      for (let y = 0; y < canvas.height; y++) {
        if (data[(y * canvas.width + canvas.width / 2) * 4] === data[0]) continue;
        first = Math.min(first, y);
        last = y;
      }
      return last - first;
    });
    assert(silhouette > 195 && silhouette < 225, "Preview must use the imported height");
    await editor.click("#approveAsset");
    const custom = await exportLevel(editor);

    const model = custom.level.assets.at(-1);
    assert(model?.gltf);
    assert.equal(model.height, 0.5);
    for (const value of ["Test use only", "Studio test", "unused-fixture-field"]) {
      assert(!custom.bytes.includes(value));
      assert(!Buffer.from(model.gltf, "base64").includes(value));
    }
    assert.equal(validateGLTF(model.gltf), 96);
    await editor.click("#undo");
    assert.deepEqual((await exportLevel(editor)).level, initial);
    await editor.close();
  }
  {
    const editor = await open(address.port);
    await editor.click("#quests");
    const dialog = editor.locator("#questEditor");
    await dialog.getByText("Load sample").click();
    const parent = dialog.getByLabel("Parent").first();
    await parent.fill("ridge");
    await dialog.getByText("Apply quest").click();
    await dialog.getByRole("alert").filter({ hasText: "Unreachable" }).waitFor();
    await parent.fill("start");
    await dialog.getByLabel("Reward").first().fill("Sunstone");
    await dialog.getByText("Apply quest").click();
    assert.equal((await exportLevel(editor)).level.quest?.branches[0]?.reward, "Sunstone");
    for (const [branch, reward] of [
      ["Plant on the ridge", "Pine badge"],
      ["Plant by the brook", "Willow badge"],
    ] as const) {
      await editor.click("#test");
      await editor.getByText("Follow the lantern").click();
      await editor.getByText(branch).click();
      const card = editor.locator('[data-kind="Quest"]');
      await card.filter({ hasText: "Sunstone, " + reward }).waitFor();
      const previousCard = await card.elementHandle();
      await editor.click("#retry");
      await editor.waitForFunction(node => !node.isConnected, previousCard);
      await card.filter({ hasText: "Sunstone, " + reward }).waitFor();
      await editor.click("#stop");
    }
    await editor.close();
  }
  // A retired card must not hide the only way out of a completed anonymous match.
  {
    const host = createStudioHost({
      ...sample,
      objects: [],
      heights: puzzle.heights,
      spawns: [
        { x: 10, z: 12 },
        { x: 11, z: 12 },
      ],
      gems: [{ x: 10, z: 10 }],
      quest: crossroads,
    });
    host.server.listen(0, "127.0.0.1");
    await once(host.server, "listening");
    try {
      const bound = host.server.address();
      assert(bound && typeof bound === "object");
      const source = await open(bound.port);
      const download = source.waitForEvent("download");
      await source.click("#exportGame");
      const file = await download;
      async function replacement(url: string, studio: boolean) {
        const player = await browser.newPage();
        try {
          async function join() {
            await player.goto(url);
            if (studio) await player.click("#join");
            await player.locator("#score").filter({ hasText: "P1" }).waitFor();
          }
          await join();
          await player.getByText("Follow the lantern").click();
          await player.locator('[data-kind="Quest"]').filter({ hasText: "Rewards: Lantern" }).waitFor();
          await player.keyboard.down("ArrowUp");
          const complete = player.locator("#score").filter({ hasText: "Level complete!" });
          await complete.waitFor();
          await player.keyboard.up("ArrowUp");
          const observer = new PeerSocket(new URL("/play", url.replace("http:", "ws:")));
          try {
            const signal = AbortSignal.timeout(10000);
            async function roster() {
              const [data] = await once(observer, "message", { signal });
              return JSON.parse(data.toString());
            }
            const first = await roster();
            assert.equal(first.slot, 1);
            assert(first.connected[0]);
            const released = (async () => {
              while ((await roster()).connected[0]) continue;
            })();
            await Promise.all([released, player.goto("about:blank")]);
            await join();
          } finally {
            observer.terminate();
          }
          await complete.waitFor();
          assert.equal(await player.locator('[data-kind="Quest"]').count(), 0);
          assert(await player.isVisible("#restart"));
          await player.click("#retry");
          await player.locator("#score").filter({ hasText: "0 / 1 gems" }).waitFor();
          assert.equal(await player.locator('[data-kind="Quest"]').count(), 0);
        } finally {
          await player.close();
        }
      }
      await replacement(source.url(), true);
      await withGame(await file.path(), url => replacement(url, false));
      await source.close();
    } finally {
      host.sockets.close();
      host.server.close();
    }
  }
  const tabs = page.locator("#levels button");
  assert.equal(await tabs.count(), 1);
  await page.locator("#copyLevel").click();
  await page.locator("#name").fill("North ridge");
  await tabs.first().click();
  assert.equal(await page.locator("#name").inputValue(), sample.name);
  await tabs.last().click();
  assert.equal(await page.locator("#name").inputValue(), "North ridge");
  await page.locator("#startLevel").click();
  await page.locator("#earlier").click();
  assert.match(await tabs.first().innerText(), /North ridge/);
  await page.locator("#later").click();
  await page.locator("#new").click();
  const blank = (await exportLevel(page)).level;
  // The renamed copy has a random ID, so level-2 remains available.
  assert.equal(blank.name, "Island 2");
  assert.equal(blank.gems.length, 1);
  await page.locator("#test").click();
  await page.locator("#score").filter({ hasText: "0 / 1 gems" }).waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#name").fill("W".repeat(64));
  await tabs.first().click();
  await tabs.last().click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.locator('[data-tool="asset:pine"]').click();
  assert(await page.locator("#remove").isDisabled());
  await page.locator("#height").fill("3");
  await page.locator("#apply").click();
  await page.locator("#deleteLevel").click();
  assert.equal(await tabs.count(), 2);
  await page.locator("#undo").click();
  assert.equal(await tabs.count(), 3);
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.locator("#redo").click();
  const projectDownload = page.waitForEvent("download");
  await page.locator("#saveProject").click();
  const savedProject = await projectDownload;
  assert.equal(savedProject.suggestedFilename(), "project.json");
  const fileBytes = await readFile(await savedProject.path());
  const saved = JSON.parse(fileBytes.toString());
  assert.equal(saved.start, saved.levels[1].id);
  assert.equal(saved.assets[0].height, 3);
  assert(!("assets" in saved.levels[0]));
  await page.locator("#deleteLevel").click();
  assert.equal(await tabs.count(), 1);
  await page
    .locator("#json")
    .setInputFiles({ name: "project.json", mimeType: "application/json", buffer: fileBytes });
  await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
  assert.equal(await page.locator("#name").inputValue(), "North ridge");
  await page.locator("#json").setInputFiles({
    name: "broken.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...saved, start: "absent" })),
  });
  await page.locator('#notice[data-error="true"]').waitFor();
  assert.equal(await page.locator("#name").inputValue(), "North ridge");
  assert.equal(await tabs.count(), 2);
  await tabs.first().click();
  assert.equal((await exportLevel(page)).level.assets[0]?.height, 3);
  await page.locator("#reset").click();
  await page.locator("#notice").filter({ hasText: "Hosted project restored" }).waitFor();
  const model = page.locator('[data-tool="asset:tent"]');
  const choose = page.waitForEvent("filechooser");
  await page.locator("#obj").click();
  await (await choose).setFiles({
    name: "tent.obj",
    mimeType: "text/plain",
    buffer: Buffer.from("v 0 0 0\nv 1 0 0\nv 0 1 1\nf 1 2 3"),
  });
  await model.waitFor();
  assert.equal(await model.getAttribute("aria-pressed"), "true");
  const canvas = page.locator("canvas");
  const bounds = await canvas.boundingBox();
  assert(bounds);
  const click = (dx: number, dy: number) =>
    canvas.click({ position: { x: bounds.width / 2 + dx, y: bounds.height / 2 + dy } });
  await click(0, 7);
  assert.match(await page.locator("#selection").innerText(), /tent.*X 10\s+Z 8/);
  await click(-46, 17);
  assert.match(await page.locator("#selection").innerText(), /tent.*X 8\s+Z 9/);
  await page.locator('[data-tool="move"]').click();
  await click(0, 7);
  assert.match(await page.locator("#selection").innerText(), /tent.*X 10\s+Z 8/);
  await click(-72, 40);
  const moved = (await exportLevel(page)).level.objects.slice(-2);
  assert.equal(moved.length, 2);
  assert(moved.every(item => item.asset === "tent" && (item.x !== 10 || item.z !== 8)));
  await page.locator("#undo").click();
  await model.click();
  const height = page.locator("#height");
  await height.fill("1.5");
  await page.locator("#apply").click();
  await page.locator("#undo").click();
  await model.click();
  assert.equal(await height.inputValue(), "1");
  await page.locator("#redo").click();
  await model.click();
  assert.equal(await height.inputValue(), "1.5");

  const { bytes, level } = await exportLevel(page);
  assert.deepEqual(level.objects.slice(0, -1), [...sample.objects, { asset: "tent", x: 10, z: 8 }]);
  const copies = compileLevel(level).placements.filter(p => p.kind === "tent");
  assert.equal(copies.length, 2);
  for (const p of copies) assert.equal(p.top, (level.heights[p.z]?.[p.x] ?? 0) + 1.5);
  assert.equal(level.assets.at(-1)?.vertices.length, 9);
  assert.equal(level.assets.at(-1)?.height, 1.5);
  await page.locator("#reset").click();
  await model.waitFor({ state: "detached" });
  await page.locator('[data-tool="raise"]').click();
  await click(216, 68);
  assert.equal((await exportLevel(page)).level.heights[8]?.[20], 0.25);
  await page.locator("#undo").click();
  // An edit followed by Undo returns to the same level object but must retain Redo.
  async function duringRestore(edit: () => Promise<void>) {
    let resume!: () => void;
    const delayed = new Promise<void>(resolve => {
      resume = resolve;
    });
    await page.route(
      "**/project.json",
      async route => {
        await delayed;
        await route.continue();
      },
      { times: 1 },
    );
    const request = page.waitForRequest("**/project.json");
    await page.locator("#reset").click();
    await request;
    await edit();
    const response = page.waitForResponse("**/project.json");
    resume();
    await (await response).finished();
    await page.evaluate(
      () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  }
  await duringRestore(async () => {
    await page.locator("#new").click();
    await page.locator("#undo").click();
  });
  assert(await page.locator("#redo").isEnabled());
  await duringRestore(() => page.locator("#name").fill("Pending name"));
  assert.equal(await page.locator("#name").inputValue(), "Pending name");
  await page.locator("#name").blur();
  await page.locator("#new").click();
  await page.locator('[data-tool="asset:crate"]').click();
  await click(0, 7);
  await page.locator("#scale").fill("1.25");
  await page.locator("#group").fill("team");
  await page.locator("#role").selectOption("dynamic");
  await page.locator("#shape").selectOption("ball");
  await page.locator("#momentum").check();
  await page.locator("#momentum").press("Control+z");
  assert(await page.locator("#momentum").isChecked());
  assert.equal(await page.locator("#group").inputValue(), "team");
  await page.locator("#mass").fill("2");
  await page.locator("#impulseX").fill("-4");
  await page.locator("#bounce").fill("0.65");
  await page.locator("#elevation").fill("2");
  await page.locator("#saveObject").click();
  await page.locator("#rotate").click();
  // Replacing the draft during a drag must not move the item restored by undo.
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2 + 7);
  await page.mouse.down();
  await page.keyboard.press("Control+z");
  await page.mouse.move(bounds.x + bounds.width / 2 - 72, bounds.y + bounds.height / 2 + 40);
  await page.mouse.up();
  assert(await page.locator("#redo").isEnabled());
  await page.locator("#redo").click();
  await page.locator("#logic button").filter({ hasText: "body" }).click();
  await page.locator("#duplicate").click();
  await click(-46, 17);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2 + 7);
  await page.mouse.down();
  // A completed check must not replace the scene or cancel an active drag.
  await page.locator("#routes").evaluate(button => (button as HTMLButtonElement).click());
  await page.locator("#routeReport").filter({ hasText: "Spawn 1" }).waitFor();
  await page.mouse.move(bounds.x + bounds.width / 2 - 72, bounds.y + bounds.height / 2 + 40, { steps: 4 });
  await page.mouse.up();
  const edited = (await exportLevel(page)).level;
  assert.deepEqual(edited.objects[0], {
    asset: "crate",
    x: 8,
    z: 11,
    role: "dynamic",
    shape: "ball",
    group: "team",
    scale: 1.25,
    bounce: 0.65,
    mass: 2,
    friction: 0.4,
    impulseX: -4,
    impulseZ: 0,
    gravity: 10,
    elevation: 2,
    rotation: 90,
  });
  assert.equal(edited.objects[1]?.group, "copy_1");
  await page.locator("#role").selectOption("trigger");
  await page.locator("#channel").selectOption("4");
  await page.locator("#saveObject").click();
  await page.locator("#logic button").filter({ hasText: "body" }).click();
  await page.locator("#role").selectOption("door");
  await page.locator("#channel").selectOption("4");
  await page.locator("#saveObject").click();
  assert.deepEqual(
    (await exportLevel(page)).level.objects.map(p => [p.role, p.channel]),
    [
      ["trigger", 4],
      ["door", 4],
    ],
  );
  for (const binary of [true, false]) {
    const ext = binary ? "glb" : "gltf";
    const bytes = gltfFixture(binary);
    await page.locator("#model").setInputFiles({
      name: "bird_" + ext + "." + ext,
      mimeType: "application/octet-stream",
      buffer: bytes,
    });
    await page.locator('[data-tool="asset:bird_' + ext + '"]').waitFor();
    if (binary) await click(0, 7);
    else await click(70, 0);
    const saved = (await exportLevel(page)).level;
    assert.equal(saved.assets.at(-1)?.gltf, bytes.toString("base64"));
    assert.equal(saved.objects.at(-1)?.asset, "bird_" + ext);
    const result = await page.evaluate(async asset => {
      const path = "/gltf.js";
      const { createModel } = await import(path);
      const model = createModel(asset);
      try {
        for (let i = 0; i < 120 && !model.group.getObjectByName("Joint"); i++)
          await new Promise(resolve => requestAnimationFrame(resolve));
        const threePath = "/three.module.js";
        const { Group, Raycaster, Vector3 } = await import(threePath);
        const parent = new Group();
        parent.position.set(20, 10, 0);
        parent.scale.setScalar(2);
        parent.add(model.group);
        model.update(0);
        const start = model.group.getObjectByProperty("isSkinnedMesh", true).boundingSphere.center.y;
        model.update(0.5);
        const mesh = model.group.getObjectByProperty("isSkinnedMesh", true);
        return [
          model.group.getObjectByName("Joint").position.y,
          mesh.material.map.image.width,
          mesh.boundingSphere.center.y - start,
          new Raycaster(new Vector3(19.5, 11, 4), new Vector3(0, 0, -1)).intersectObject(model.group).length,
        ];
      } finally {
        model.dispose();
      }
    }, saved.assets.at(-1));
    assert.deepEqual(result, [0.25, 1, 0.25, 1]);
  }
  const interactive = await exportLevel(page);
  await page.locator("#new").click();
  await page
    .locator("#json")
    .setInputFiles({ name: "interactive.json", mimeType: "application/json", buffer: interactive.bytes });
  await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
  assert.deepEqual((await exportLevel(page)).level, interactive.level);
  await page.locator("#reset").click();
  await page.locator("#notice").filter({ hasText: "Hosted project restored" }).waitFor();
  const invalid = Buffer.from(bytes);
  invalid[invalid.indexOf(level.name)] = 255;
  await page
    .locator("#json")
    .setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: invalid });
  await page.locator('#notice[data-error="true"]').waitFor();
  assert.equal(await model.count(), 0);
  const reopen = page.waitForEvent("filechooser");
  await page.locator("#open").click();
  await (await reopen).setFiles({ name: "level.json", mimeType: "application/json", buffer: bytes });
  await model.waitFor();
  assert.deepEqual((await exportLevel(page)).level, level);

  // The first gem lies directly north of player one.
  await page.locator("#test").click();
  const score = page.locator("#score");
  await score.filter({ hasText: "0 / 5 gems" }).waitFor();
  await page.keyboard.down("w");
  await score.filter({ hasText: "1 / 5 gems" }).waitFor();
  await page.keyboard.up("w");
  await page.keyboard.press("Escape");
  await model.waitFor();

  // Replace the host on the same port without reloading the editor or losing the draft.
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  const replacement = createStudioHost({
    ...interactive.level,
    name: "Hosted",
    gems: level.gems.slice(0, 2),
  });
  replacement.server.listen(address.port, "127.0.0.1");
  await once(replacement.server, "listening");
  try {
    const second = await open(address.port);
    await page.evaluate(() => {
      window.addEventListener(
        "simwren:draw",
        () => {
          document.body.dataset.firstScore = document.querySelector("#score")?.textContent ?? "";
        },
        { once: true },
      );
    });
    await page.locator("#join").click();
    await score.filter({ hasText: "P1 · 0 / 2 gems" }).waitFor();
    assert.equal(await page.locator("body").getAttribute("data-first-score"), "P1 · 0 / 2 gems");
    const joined = new Promise<void>(resolve =>
      second.once("websocket", socket =>
        socket.on("framereceived", ({ payload }) => {
          if (JSON.parse(payload.toString()).state.joined[1]) resolve();
        }),
      ),
    );
    await second.locator("#join").click();
    const other = second.locator("#score");
    await other.filter({ hasText: "P2 · 0 / 2 gems" }).waitFor();
    await Promise.race([
      joined,
      second.waitForTimeout(10000).then(() => {
        throw new Error("Idle slot did not join");
      }),
    ]);
    await page.bringToFront();
    await page.keyboard.down("ArrowUp");
    await other.filter({ hasText: "P2 · 1 / 2 gems" }).waitFor();
    await page.keyboard.up("ArrowUp");
    await score.filter({ hasText: "P1 · 1 / 2 gems" }).waitFor();
    await page.locator("#stop").click();
    await model.waitFor();
    assert.deepEqual((await exportLevel(page)).level, level);
    await page.locator("#reset").click();
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>("#name")?.value === "Hosted");
    await page.locator("#json").setInputFiles({
      name: "fresh.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ ...sample, name: "Imported source" })),
    });
    await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
    await page.locator("#name").fill("Imported draft");
    await page.locator("#name").blur();
    await page.locator("#draft").filter({ hasText: "Draft saved" }).waitFor();
    await page.reload();
    await page.locator("#draft").filter({ hasText: "Imported project" }).waitFor();
    await page.locator("#name").fill("Hosted edit");
    await page.locator("#name").blur();
    await page.locator("#recover").click();
    assert.equal(await page.locator("#name").inputValue(), "Imported draft");
    await page.keyboard.press("Control+z");
    await page.locator("#draft").filter({ hasText: "Draft saved" }).waitFor();
    await page.reload();
    await page.locator("#recover").click();
    assert.equal(await page.locator("#name").inputValue(), "Hosted edit");
    await page.locator("#json").setInputFiles({
      name: "other.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ ...sample, name: "Other source" })),
    });
    await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
    await page.locator("#undo").click();
    await page.locator("#discard").click();
    await page.locator("#draft").filter({ hasText: "Draft discarded" }).waitFor({ timeout: 5000 });
    await page.reload();
    await page.locator("#draft").filter({ hasText: "Autosave ready" }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    for (const socket of replacement.sockets.clients) socket.terminate();
    replacement.sockets.close();
    replacement.server.close();
  }
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
