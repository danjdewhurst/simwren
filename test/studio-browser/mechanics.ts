import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Page } from "playwright-core";
import { sample } from "../../examples/studio/sample.ts";
import { downloadFrom, type StudioFixture, exportLevel } from "./fixture.ts";

export async function mechanics({ open }: StudioFixture) {
  await terrain(await open());
  {
    const editor = await open();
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
        const { defaultTree, showTree }: typeof import("../../examples/studio/behaviour-panel.ts") =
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
  {
    const editor = await open();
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
  const prefabs = await open();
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
  const download = await downloadFrom(prefabs, "#saveProject");
  const buffer = await readFile(await download.path());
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
}

type Spot = { x: number; z: number };
/** Return the page position of a cell, and the cells with a red outline. Both come from the drawn scene. */
async function project(page: Page) {
  await page.evaluate(async () => {
    const { Scene, Vector3 } = await import("three");
    const original = Scene.prototype.onBeforeRender;
    Scene.prototype.onBeforeRender = function (...args) {
      const camera = args[2];
      Object.assign(window, {
        locate(x: number, y: number, z: number) {
          const at = new Vector3(x, y, z).project(camera);
          const box = document.querySelector("canvas")?.getBoundingClientRect();
          if (!box) throw new Error("Missing canvas");
          return { x: box.x + ((at.x + 1) / 2) * box.width, y: box.y + ((1 - at.y) / 2) * box.height };
        },
      });
      const marked = new Set<string>();
      let brushCells = 0;
      let overlay = 0;
      let top = 0;
      this.traverseVisible(node => {
        const { material, parent, geometry } = node as import("three").Mesh<
          import("three").BufferGeometry,
          import("three").MeshBasicMaterial
        >;
        const points = geometry?.getAttribute("position");
        if (
          material?.color?.getHex() === 0xffb52e &&
          points.count % 6 === 0 &&
          !material.depthTest &&
          material.opacity < 0.5
        ) {
          brushCells = points.count / 6;
          geometry.computeBoundingBox();
          overlay = geometry.boundingBox?.max.y ?? 0;
        }
        // The grid follows the terrain, without the grass.
        if (material?.color?.getHex() === 0x255d40) {
          geometry.computeBoundingBox();
          top = geometry.boundingBox?.max.y ?? 0;
        }
        if (material?.color?.getHex() === 0xff2351) marked.add(parent?.position.x + "," + parent?.position.z);
      });
      document.body.dataset.marked = [...marked].join(" ");
      // Two triangles draw each cell of the brush.
      document.body.dataset.brush = String(brushCells);
      document.body.dataset.top = String(top);
      document.body.dataset.overlay = overlay.toFixed(2);
      original.apply(this, args);
    };
  });
  return async ({ x, z }: Spot, height = 0) => {
    await page.mouse.move(1, 1);
    await page.waitForFunction(() => "locate" in window);
    return page.evaluate(
      ([x, y, z]) =>
        (window as unknown as { locate(...at: number[]): { x: number; y: number } }).locate(x, y, z),
      [x, height, z] as const,
    );
  };
}

async function terrain(page: Page) {
  const notice = page.locator("#notice");
  const level = async () => (await exportLevel(page)).level;
  const heights = async () => (await level()).heights;
  const locate = await project(page);
  // A new frame gives the camera.
  await page.locator("#grid").click();
  await page.locator("#grid").click();
  const tool = (name: string) => page.locator(`[data-tool="${name}"]`).click();
  const size = (n: number) => page.locator("#brush" + n).click();
  const to = async (cell: Spot, height = 0, steps = 1) => {
    const { x, y } = await locate(cell, height);
    return () => page.mouse.move(x, y, { steps });
  };
  /** Press on the first cell and visit the others. Each entry can give its height. */
  async function press(...cells: (Spot & { y?: number })[]) {
    const moves: (() => Promise<void>)[] = [];
    for (const cell of cells) moves.push(await to(cell, cell.y));
    for (const [i, move] of moves.entries()) {
      await move();
      if (i === 0) await page.mouse.down();
    }
  }
  const changes = (before: number[][], after: number[][]) =>
    after.flatMap((row, z) => row.flatMap((y, x) => (y === before[z]?.[x] ? [] : [`${x},${z}:${y}`])));
  // Undo drops an open stroke also when there is nothing to undo.
  const fresh = await heights();
  assert(await page.locator("#undo").isDisabled());
  await tool("raise");
  await press({ x: 10, z: 12 });
  await page.keyboard.press("Control+z");
  await page.mouse.up();
  assert.deepEqual(await heights(), fresh);
  assert(await page.locator("#undo").isDisabled());

  const flat = {
    ...sample,
    heights: sample.heights.map(row => row.map(() => 0)),
    objects: [{ asset: "crate", x: 10, z: 8 }],
    spawns: [
      { x: 2, z: 14 },
      { x: 18, z: 14 },
    ],
    gems: [{ x: 2, z: 2 }],
  };
  await page.locator("#json").setInputFiles({
    name: "flat.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(flat)),
  });
  await notice.filter({ hasText: "Level opened" }).waitFor();
  const start = await heights();

  // One fast stroke crosses the crate. It paints a band without a gap, and the crate stays.
  await tool("raise");
  assert.equal(await page.locator("#brush3").getAttribute("aria-pressed"), "true");
  await press({ x: 10, z: 8 }, { x: 14, z: 8 }, { x: 10, z: 8 });
  await page.mouse.up();
  await notice.filter({ hasText: "Terrain updated" }).waitFor();
  const band = await level();
  assert.deepEqual(
    changes(start, band.heights),
    [7, 8, 9].flatMap(z => [9, 10, 11, 12, 13, 14, 15].map(x => `${x},${z}:0.25`)),
  );
  assert.deepEqual(band.objects, flat.objects);
  // One undo removes the whole stroke.
  await page.locator("#undo").click();
  assert.deepEqual(await heights(), start);
  await page.locator("#redo").click();
  assert.deepEqual(await heights(), band.heights);

  // A click is a stroke of one brush, and it does not count twice.
  await tool("lower");
  await size(1);
  await press({ x: 14, z: 8, y: 0.25 });
  await page.mouse.up();
  assert.deepEqual(changes(band.heights, await heights()), ["14,8:0"]);
  await page.locator("#undo").click();

  // Level spreads the height of the first cell.
  await tool("level");
  await press({ x: 14, z: 8, y: 0.25 }, { x: 14, z: 5 });
  await page.mouse.up();
  assert.deepEqual(changes(band.heights, await heights()), ["14,5:0.25", "14,6:0.25"]);
  await page.locator("#undo").click();
  // Smooth flattens a lone peak.
  await tool("raise");
  const peak = { x: 5, z: 12 };
  await press(peak);
  await page.mouse.up();
  assert.deepEqual(changes(band.heights, await heights()), ["5,12:0.25"]);
  await tool("smooth");
  await press({ ...peak, y: 0.25 });
  await page.mouse.up();
  assert.deepEqual(await heights(), band.heights);
  // A stroke without a change adds no undo step.
  await tool("lower");
  await press(peak);
  await page.mouse.up();
  await notice.filter({ hasText: "Terrain unchanged" }).waitFor();
  await page.locator("#undo").click();
  assert.deepEqual(changes(band.heights, await heights()), ["5,12:0.25"]);
  await page.locator("#undo").click();

  // The brush shows its cells. The keys change its size, but not in a text field.
  const shown = (count: number) =>
    page.waitForFunction(count => document.body.dataset.brush === String(count), count);
  await tool("raise");
  await (await to({ x: 10, z: 12 }))();
  await shown(1);
  await page.keyboard.press("]");
  await shown(9);
  await page.keyboard.press("]");
  await page.keyboard.press("]");
  await shown(25);
  assert.equal(await page.locator("#brush5").getAttribute("aria-pressed"), "true");
  const name = await page.locator("#name").inputValue();
  await page.locator("#name").press("End");
  await page.keyboard.type("[");
  assert.equal(await page.locator("#name").inputValue(), name + "[");
  assert.equal(await page.locator("#brush5").getAttribute("aria-pressed"), "true");
  await page.locator("#name").blur();
  await notice.filter({ hasText: "Level renamed" }).waitFor();
  await page.locator("#undo").click();
  await tool("raise");
  await page.keyboard.press("[");
  await (await to({ x: 10, z: 12 }))();
  await shown(9);

  // Escape, a lost pointer and Undo each drop an open stroke. The release and later moves add nothing.
  const saved = await heights();
  const drop: [string, () => Promise<void>][] = [
    ["Escape", () => page.keyboard.press("Escape")],
    [
      "lost pointer",
      () =>
        page.locator("canvas").evaluate(canvas => {
          for (let id = 0; id < 10; id++) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
        }),
    ],
  ];
  for (const [cause, act] of drop) {
    await tool("raise");
    await press({ x: 10, z: 12 }, { x: 12, z: 12 });
    await page.waitForFunction(() => document.body.dataset.top === "0.25");
    await act();
    await (await to({ x: 13, z: 12 }))();
    await notice.filter({ hasText: "Stroke cancelled" }).waitFor();
    await page.mouse.up();
    assert.deepEqual(await heights(), saved, cause);
    assert(await page.locator("#redo").isEnabled(), cause + " keeps Redo");
    await press(peak);
    await page.mouse.up();
    await notice.filter({ hasText: "Terrain updated" }).waitFor();
    await page.locator("#undo").click();
  }
  await tool("raise");
  await press({ x: 10, z: 12 });
  await page.keyboard.press("Control+z");
  await page.mouse.up();
  assert.deepEqual(await heights(), start, "Undo during a stroke");
  await page.locator("#redo").click();

  // The brush returns to the restored ground while the pointer stays.
  await tool("raise");
  await press({ x: 10, z: 12 });
  await page.waitForFunction(() => document.body.dataset.overlay === "0.28");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.body.dataset.overlay === "0.03");
  await page.mouse.up();

  // One event can leave the island or enter it. The stroke reaches the edge, but does not join two visits.
  await tool("raise");
  await size(1);
  await press({ x: 6, z: 12 }, { x: 6, z: 24 }, { x: 15, z: 24 }, { x: 15, z: 12 });
  await page.mouse.up();
  await notice.filter({ hasText: "Terrain updated" }).waitFor();
  const visits = changes(saved, await heights()).map(change => change.split(":")[0] ?? "");
  for (const x of [6, 15])
    for (const z of [12, 13, 14, 15, 16]) assert(visits.includes(x + "," + z), x + "," + z + " in " + visits);
  assert(!visits.some(cell => /^(9|10|11|12),/.test(cell)), String(visits));
  await page.locator("#undo").click();

  // A second finger neither paints nor ends the stroke.
  await tool("raise");
  await size(1);
  const one = await locate({ x: 6, z: 12 });
  const two = await locate({ x: 7, z: 12 });
  const far = await locate({ x: 14, z: 12 });
  const touch = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) =>
    touch.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map((point, id) => ({ ...point, id })),
    });
  await send("touchStart", [one]);
  await send("touchStart", [one, far]);
  await send("touchMove", [two, { ...far, y: far.y + 30 }]);
  await send("touchEnd", [two]);
  await send("touchEnd", []);
  await notice.filter({ hasText: "Terrain updated" }).waitFor();
  assert.deepEqual(changes(saved, await heights()), ["6,12:0.25", "7,12:0.25"]);
  await page.locator("#undo").click();

  // A cliff at a start is refused. The terrain returns, and the start gets a red outline.
  await tool("raise");
  await size(5);
  for (let i = 1; i <= 4; i++) {
    await press({ x: 7, z: 3, y: (i - 1) / 4 });
    await page.mouse.up();
    await page.waitForFunction(i => document.body.dataset.top === String(i / 4), i);
  }
  const plateau = await heights();
  assert.equal(plateau[3]?.[7], 1);
  await tool("level");
  await size(1);
  await press({ x: 7, z: 3, y: 1 }, { x: 2, z: 2 });
  await page.mouse.up();
  await notice.filter({ hasText: /walkable terrain at gems\[0\]/ }).waitFor();
  await page.waitForFunction(() => document.body.dataset.marked === "2,2");
  await page.waitForFunction(() => document.body.dataset.overlay === "0.03");
  assert.deepEqual(await heights(), plateau);
  await page.close();
}
