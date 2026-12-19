import { WebSocket as PeerSocket } from "ws";
import assert from "node:assert/strict";
import { once } from "node:events";
import { crossroads, sample } from "../../examples/studio/sample.ts";
import { puzzle } from "../../examples/studio/two-switch.ts";
import { withGame } from "../studio-export.ts";
import { type StudioFixture, exportLevel } from "./fixture.ts";

export async function quests({ browser, open, serve }: StudioFixture) {
  {
    const editor = await open();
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
    const host = await serve({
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
    const source = await open(host.port);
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
  }
}
