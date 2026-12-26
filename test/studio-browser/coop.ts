import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { starter } from "../../examples/studio/sample.ts";
import { puzzle } from "../../examples/studio/two-switch.ts";
import { downloadFrom, type StudioFixture, exportLevel } from "./fixture.ts";

/** Read the drawn explorers. Only an explorer has two boot groups inside it, and the first one is the NPC. */
async function follow(page: Page) {
  await page.evaluate(async () => {
    const { Scene } = await import("three");
    const original = Scene.prototype.onBeforeRender;
    Scene.prototype.onBeforeRender = function (...args) {
      const explorers = this.children
        .filter(
          node =>
            node.children.filter(child => child.type === "Group" && child.children.length === 1).length === 2,
        )
        .slice(1);
      explorers.forEach(({ position, visible, children }, i) => {
        const tag = children.some(child => child.type === "Sprite" && child.visible);
        document.body.dataset["p" + (i + 1)] = JSON.stringify({ x: position.x, z: position.z, visible, tag });
      });
      original.apply(this, args);
    };
  });
  type Drawn = { x: number; z: number; visible: boolean; tag: boolean };
  const read = (slot: 1 | 2): Promise<Drawn> =>
    page.evaluate(slot => JSON.parse(document.body.dataset["p" + slot] ?? "{}"), slot);
  async function until(slot: 1 | 2, x: number, z: number) {
    await page.waitForFunction(
      ([slot, x, z]) => {
        const drawn = JSON.parse(document.body.dataset["p" + slot] ?? "{}");
        return Math.hypot(drawn.x - x, drawn.z - z) < 0.3;
      },
      [slot, x, z] as const,
    );
  }
  /** Wait for a distance, not for a place. A slow frame can step over a place. */
  async function moved(slot: 1 | 2, from: Drawn, sign: 1 | -1) {
    await page.waitForFunction(
      ([slot, z, sign]) => {
        const drawn = JSON.parse(document.body.dataset["p" + slot] ?? "{}");
        return (drawn.z - z) * sign > 0.5;
      },
      [slot, from.z, sign] as const,
    );
  }
  /** Read a place at rest. The drawn explorer still follows the last tick after the key is up. */
  const settled = (slot: 1 | 2): Promise<Drawn> =>
    page.evaluate(async slot => {
      const drawn = () => document.body.dataset["p" + slot] ?? "{}";
      let last = drawn();
      for (let still = 0; still < 10; still++) {
        await new Promise(requestAnimationFrame);
        if (drawn() !== last) still = 0;
        last = drawn();
      }
      return JSON.parse(last);
    }, slot);
  return { read, until, moved, settled };
}

export async function coop({ open }: StudioFixture) {
  const page = await open();
  await page.setViewportSize({ width: 900, height: 600 });
  const { read, until, moved, settled } = await follow(page);
  const unhosted = page.locator("#notHosted");
  assert(await unhosted.isHidden());
  await page.locator("#json").setInputFiles({
    name: "plates.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...puzzle, panels: starter })),
  });
  await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
  assert(await unhosted.isVisible());
  await page.locator("#undo").click();
  assert(await unhosted.isHidden());
  await page.locator("#redo").click();

  const score = page.locator("#score");
  async function start(id: "duo" | "test") {
    await page.locator("#" + id).click();
    await score.filter({ hasText: "Custom rules" }).waitFor();
    await until(1, 2, 4);
    if (id === "duo") await until(2, 2, 8);
  }
  /** Hold one input until its player moved. The other player must stay. */
  async function moves(slot: 1 | 2, down: () => Promise<void>, up: () => Promise<void>, sign: 1 | -1) {
    const other = slot === 1 ? 2 : 1;
    const from = await read(slot);
    const before = await settled(other);
    await down();
    await moved(slot, from, sign);
    await up();
    assert.deepEqual(await read(other), before);
  }
  const key = (slot: 1 | 2, code: string, sign: 1 | -1) =>
    moves(
      slot,
      () => page.keyboard.down(code),
      () => page.keyboard.up(code),
      sign,
    );

  await start("duo");
  for (const slot of [1, 2] as const) {
    const { visible, tag } = await read(slot);
    assert.deepEqual([visible, tag], [true, true]);
  }
  await key(1, "KeyS", 1);
  await key(2, "ArrowDown", 1);
  // A short tap also moves player 2 during a hold on the other axis.
  const tapped = await settled(2);
  await page.keyboard.down("ArrowRight");
  await page.evaluate(() => {
    for (const type of ["keydown", "keyup"])
      document.body.dispatchEvent(
        new KeyboardEvent(type, { code: "ArrowUp", key: "ArrowUp", bubbles: true }),
      );
  });
  await page.waitForFunction(z => JSON.parse(document.body.dataset.p2 ?? "{}").z < z - 0.1, tapped.z);
  await page.keyboard.up("ArrowRight");
  // A gamepad belongs to player 1.
  await page.evaluate(() => {
    const pad = { index: 0, connected: true, mapping: "standard", axes: [0, 0], buttons: [] };
    Object.assign(window, { pad });
    navigator.getGamepads = () => [pad as unknown as Gamepad];
  });
  const push = (y: number) =>
    page.evaluate(y => {
      Object.assign((window as unknown as { pad: object }).pad, { axes: [0, y] });
    }, y);
  await page.waitForTimeout(200);
  await moves(
    1,
    () => push(-0.9),
    () => push(0),
    -1,
  );
  // Each player has on-screen buttons.
  const button = page.locator("#pad2 [data-dir=w]");
  await moves(
    2,
    async () => {
      await button.hover();
      await page.mouse.down();
    },
    () => page.mouse.up(),
    -1,
  );

  // A choice goes to the selected seat only.
  await page.locator("#seat2").click();
  await page.getByText("Talk to the ranger").click();
  await page.getByText("Take a map").click();
  await page.getByText("Trail map").waitFor();
  await page.locator("#seat1").click();
  await page.getByText("Talk to the ranger").waitFor();
  assert.equal(await page.getByText("Trail map").count(), 0);

  // Escape ends every hold, also in the next playtest while the keys stay down.
  await page.keyboard.down("ArrowLeft");
  await page.keyboard.down("KeyA");
  await page.keyboard.press("Escape");
  await page.locator("#pad2").waitFor({ state: "hidden" });
  await start("duo");
  await page.keyboard.down("ArrowLeft");
  await page.keyboard.down("KeyA");
  await page.waitForTimeout(1000);
  assert.deepEqual([(await read(1)).x, (await read(2)).x], [2, 2]);
  await page.keyboard.up("ArrowLeft");
  await page.keyboard.up("KeyA");

  // Focus loss also drops a press that no tick has read yet.
  const lost = await page.evaluate(async () => {
    const before = document.body.dataset.p2;
    for (const type of ["blur", "pagehide"]) {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { code: "ArrowDown", key: "ArrowDown", bubbles: true }),
      );
      window.dispatchEvent(new Event(type));
      document.body.dispatchEvent(
        new KeyboardEvent("keyup", { code: "ArrowDown", key: "ArrowDown", bubbles: true }),
      );
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    return [before, document.body.dataset.p2];
  });
  assert.equal(lost[1], lost[0]);

  // Two plates need both players.
  for (const code of ["KeyD", "ArrowRight"]) await page.keyboard.down(code);
  await score.filter({ hasText: "Level complete!" }).waitFor();
  for (const code of ["KeyD", "ArrowRight"]) await page.keyboard.up(code);
  await page.getByRole("button", { name: "Play again" }).click();
  await score.filter({ hasText: "Custom rules" }).waitFor();
  await until(1, 2, 4);
  await until(2, 2, 8);
  await page.locator("#stop").click();
  // The buttons of the last match must not keep it alive.
  assert.deepEqual(
    await page.evaluate(() =>
      ["seat1", "seat2", "retry", "restart"].filter(id => document.getElementById(id)?.onclick),
    ),
    [],
  );

  // Solo keeps both key sets on player 1.
  await start("test");
  assert(await page.locator("#pad2").isHidden());
  assert(await page.locator("#seats").isHidden());
  const solo = await read(1);
  assert.deepEqual([solo.tag, (await read(2)).visible], [false, false]);
  await key(1, "ArrowDown", 1);
  await key(1, "KeyW", -1);
  await page.locator("#stop").click();

  await inspectorChanges(page);
  await firedTick(page);
  await page.close();
}

/** The log of fired rules counts ticks. A look at the other player's panels is not a tick. */
async function firedTick(page: Page) {
  const timed = structuredClone(puzzle);
  timed.rules?.variables.push({ name: "bells", initial: 0 });
  timed.rules?.handlers.push({ on: { seconds: 3 }, conditions: [], actions: [{ add: "bells", amount: 1 }] });
  await page.locator("#json").setInputFiles({
    name: "timed.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...timed, panels: starter })),
  });
  await page.locator("#notice").filter({ hasText: "Level opened" }).waitFor();
  await page.locator("#duo").click();
  await page.evaluate(() => {
    for (let i = 0; i < 6; i++) document.getElementById(i % 2 ? "seat1" : "seat2")?.click();
  });
  // The rule fires in the tick after 60 ticks of 50 ms.
  await page.locator("#inspector").getByText("Timer · 3 s · tick 61").waitFor();
  await page.locator("#stop").click();
}

/** An object change that the author did not apply must not go without a message. */
async function inspectorChanges(page: Page) {
  const notice = page.locator("#notice");
  const role = page.locator("#role");
  const roles = async () => (await exportLevel(page)).level.objects.map(object => object.role);
  const logic = page.locator("#logic button");
  // The door has no rule, so another behaviour is valid.
  await logic.filter({ hasText: "door" }).click();
  await role.selectOption("lift");
  await page.locator("#duo").click();
  await notice.filter({ hasText: "Object updated · P1: WASD" }).waitFor();
  await page.locator("#stop").click();
  assert.deepEqual(await roles(), ["switch", "switch", "lift"]);
  await page.locator("#undo").click();
  assert.deepEqual(await roles(), ["switch", "switch", "door"]);

  await logic.filter({ hasText: "door" }).click();
  await role.selectOption("lift");
  await logic.first().click();
  await notice.filter({ hasText: "Object updated · X 4" }).waitFor();
  assert.deepEqual(await roles(), ["switch", "switch", "lift"]);

  // A rule needs this switch. The first attempt explains, and the second one discards the change.
  await role.selectOption("");
  await page.locator("#duo").click();
  await notice.filter({ hasText: /Rule 1 needs the switch.*discard the change/ }).waitFor();
  assert(await page.locator("#stop").isHidden());
  assert.equal(await role.inputValue(), "");
  await logic.last().click();
  await notice.filter({ hasText: "Object change discarded · X 8" }).waitFor();
  assert.deepEqual(await roles(), ["switch", "switch", "lift"]);
  // Without a change, nothing is saved.
  await logic.first().click();
  assert.match(await notice.innerText(), /^X 4/);

  await everyPath(page);
}

/** Each action refreshes the Inspector or replaces the selection. None may drop an open scale. */
async function everyPath(page: Page) {
  const notice = page.locator("#notice");
  const door = page.locator("#logic button").filter({ hasText: "8, 4" });
  const scale = async () => (await exportLevel(page)).level.objects.find(o => o.x === 8 && o.z === 4)?.scale;
  let size = 1;
  async function edit() {
    await door.click();
    // The door model fits its cell only up to this scale.
    size = size === 0.5 ? 0.75 : 0.5;
    await page.locator("#scale").fill(String(size));
  }
  const file = (name: string, text: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  const actions: Record<string, () => Promise<void>> = {
    "save prefab": async () => {
      await page.locator("#prefabName").fill("Gate");
      await page.locator("#savePrefab").click();
      await notice.filter({ hasText: "Prefab save complete" }).waitFor();
    },
    "place prefab": () => page.locator("#placePrefab").click(),
    "detach prefab": () => page.locator("#detach").click(),
    "apply model": async () => {
      await page.locator("#height").fill("1.5");
      await page.locator("#apply").click();
      assert.equal((await exportLevel(page)).level.assets.find(a => a.id === "crate")?.height, 1.5);
    },
    "import model": async () => {
      await page.locator("#model").setInputFiles(file("tent.obj", "v 0 0 0\nv 1 0 0\nv 0 1 1\nf 1 2 3"));
      await notice.filter({ hasText: "Imported tent" }).waitFor();
    },
    "generate model": async () => {
      await page.locator("#generateAsset").click();
      await page.locator("#assetReview button", { hasText: "Cancel" }).click();
    },
    "copy level": () => page.locator("#copyLevel").click(),
    "add exit": async () => {
      await page.locator("#condition").selectOption("touch");
      await page.locator("#arrival").selectOption("1");
      await page.locator("#setExit").click();
    },
  };
  for (const [name, act] of Object.entries(actions)) {
    await edit();
    await act();
    assert.equal(await scale(), size, name);
  }

  // A download has the change that is on screen.
  for (const id of ["saveProject", "export", "exportGame"]) {
    await edit();
    const file = await downloadFrom(page, "#" + id);
    // The archive stores its files without compression.
    const text = await readFile(await file.path(), "utf8");
    assert.match(text, new RegExp(`"x":8,"z":4,"asset":"[^"]+","scale":${size}[,}]`), id);
    await notice.filter({ hasText: /^Object updated · E/ }).waitFor();
  }
  // Model and exit changes have their own buttons. The file lacks them, but they stay open.
  await edit();
  const [width, condition] = [page.locator("#width"), page.locator("#condition")];
  const oldWidth = await width.inputValue();
  assert.equal(await condition.inputValue(), "complete");
  await width.fill("1.3");
  await condition.selectOption("touch");
  const partial = await downloadFrom(page, "#saveProject");
  assert(!(await readFile(await partial.path(), "utf8")).includes('"width":1.3'));
  await notice
    .filter({
      hasText:
        /^Object updated · .*The open model change is not included · The open exit change is not included$/,
    })
    .waitFor();
  assert.equal(await width.inputValue(), "1.3");
  assert.equal(await condition.inputValue(), "touch");
  await width.fill(oldWidth);
  await condition.selectOption("complete");
  await downloadFrom(page, "#saveProject");
  await notice
    .filter({ hasText: /^Exported project\.json · npm run start:studio -- project\.json$/ })
    .waitFor();

  // An invalid change stops the download once. The second attempt discards it.
  await door.click();
  await page.locator("#scale").fill("9");
  await page.locator("#saveProject").click();
  await notice.filter({ hasText: "repeat the action to discard the change" }).waitFor();
  assert.equal(await page.locator("#scale").inputValue(), "9");
  await downloadFrom(page, "#saveProject");
  await notice.filter({ hasText: "Object change discarded · Exported project.json" }).waitFor();
  assert.equal(await page.locator("#scale").inputValue(), String(size));

  // A warning from Undo does not make the next action discard a valid change.
  const next: Record<string, () => Promise<void>> = {
    select: () => page.locator("#logic button").first().click(),
    tool: () => page.locator('[data-tool="erase"]').click(),
    rules: async () => {
      await page.locator("#rules").click();
      await page.locator("#ruleEditor button", { hasText: "Cancel" }).click();
    },
    playtest: async () => {
      await page.locator("#test").click();
      await page.locator("#stop").click();
    },
  };
  for (const [name, act] of Object.entries(next)) {
    await edit();
    await page.locator(name === "tool" ? "#reset" : "#undo").click();
    await notice.filter({ hasText: "The object change is not applied" }).waitFor();
    await act();
    // Read the field. Chrome drops the eleventh download in one second.
    await door.click();
    assert.equal(await page.locator("#scale").inputValue(), String(size), name);
  }

  // History and the project buttons warn first. The second press discards.
  for (const id of ["undo", "reset"]) {
    await edit();
    await page.locator("#" + id).click();
    await notice.filter({ hasText: "The object change is not applied" }).waitFor();
    assert.equal(await page.locator("#scale").inputValue(), String(size));
    await page.locator("#" + id).click();
    await notice.filter({ hasText: id === "undo" ? "Undone" : "Hosted project restored" }).waitFor();
  }
}
