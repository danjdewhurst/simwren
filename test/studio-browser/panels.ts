import assert from "node:assert/strict";
import { withGame } from "../studio-export.ts";
import type { StudioFixture } from "./fixture.ts";

export async function panels({ browser, open, errors }: StudioFixture) {
  const editor = await open();
  await editor.evaluate(async () => {
    const path = "/player-ui.js";
    const { playerUI }: typeof import("../../examples/studio/player-ui.ts") = await import(path);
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
