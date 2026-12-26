import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { sample } from "../../examples/studio/sample.ts";
import { compileLevel } from "../../src/level3d.ts";
import { gltfFixture } from "../gltf-fixture.ts";
import { downloadFrom, type StudioFixture, exportLevel } from "./fixture.ts";

export async function journey({ open, port, serve, closeHost }: StudioFixture) {
  const page = await open();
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
  const savedProject = await downloadFrom(page, "#saveProject");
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
  const [choose] = await Promise.all([page.waitForEvent("filechooser"), page.locator("#obj").click()]);
  await choose.setFiles({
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
        const mesh = model.group.getObjectByProperty("isSkinnedMesh", true);
        const ray = new Raycaster(new Vector3(19.5, 11, 4), new Vector3(0, 0, -1));
        // The ray also measures the bounds of the current pose. The renderer keeps the matrices up to date.
        const hits = () => {
          parent.updateMatrixWorld(true);
          return ray.intersectObject(model.group).length;
        };
        model.update(0);
        hits();
        const start = mesh.boundingSphere.center.y;
        model.update(0.5);
        const found = hits();
        return [
          model.group.getObjectByName("Joint").position.y,
          mesh.material.map.image.width,
          mesh.boundingSphere.center.y - start,
          found,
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
  const [reopen] = await Promise.all([page.waitForEvent("filechooser"), page.locator("#open").click()]);
  await reopen.setFiles({ name: "level.json", mimeType: "application/json", buffer: bytes });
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
  await closeHost();
  await serve(
    {
      ...interactive.level,
      name: "Hosted",
      gems: level.gems.slice(0, 2),
    },
    port,
  );
  const second = await open();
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
}
