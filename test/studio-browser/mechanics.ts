import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { sample } from "../../examples/studio/sample.ts";
import { type StudioFixture, exportLevel } from "./fixture.ts";

export async function mechanics({ open }: StudioFixture) {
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
}
