import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import type { Page } from "playwright-core";
import { chromium } from "playwright-core";
import { createStudioHost } from "../examples/studio/serve.ts";
import { puzzle } from "../examples/studio/two-switch.ts";
import { withGame } from "./studio-export.ts";

const level = structuredClone(puzzle);
level.assets.push({
  id: "robot",
  width: 6,
  height: 6,
  depth: 1.8,
  color: "#ffffff",
  vertices: [],
  gltf: readFileSync("test/fixtures/robot.gltf").toString("base64"),
});
level.objects.push({ asset: "robot", x: 10, z: 9 });
level.panels = [
  {
    layout: "Dialogue",
    text: "Welcome to the workshop",
    page: "start",
    when: "",
    buttons: [{ label: "Okay", page: "start", item: "" }],
  },
];
const { server, sockets } = createStudioHost(level);
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? "/usr/bin/google-chrome",
  args: ["--enable-unsafe-swiftshader"],
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors: string[] = [];
  async function exercise(client: Page) {
    client.setDefaultTimeout(60000);
    const speed = client.getByLabel("Speed", { exact: true });
    if (client !== page) {
      await client.setViewportSize({ width: 320, height: 568 });
      await client.getByText("Welcome to the workshop").waitFor();
      await speed.waitFor({ state: "attached" });
      assert(await speed.isHidden());
      await client.getByText("Panels", { exact: true }).click();
      await client.setViewportSize({ width: 1200, height: 800 });
    }
    await speed.waitFor();
    await client.evaluate(() => {
      document.body.dataset.arrow = "0";
      window.addEventListener("keydown", e => {
        if (e.key === "ArrowRight") document.body.dataset.arrow = "1";
      });
    });
    await speed.focus();
    await client.keyboard.down("ArrowRight");
    await client.waitForTimeout(200);
    await client.keyboard.up("ArrowRight");
    assert.equal(await speed.inputValue(), "0.05");
    assert.equal(await client.locator("body").getAttribute("data-arrow"), "0");
    await client.evaluate(async () => {
      const path = "/three.module.js";
      const { SkinnedMesh } = await import(path);
      const compute = SkinnedMesh.prototype.computeBoundingSphere;
      SkinnedMesh.prototype.computeBoundingSphere = function () {
        compute.call(this);
        if (this.name === "Robot") {
          const { dataset } = document.body;
          dataset.y = String(this.skeleton.bones[0].position.y);
          dataset.face = String(this.morphTargetInfluences[0]);
          dataset.arm = String(this.skeleton.bones[3].quaternion.w);
        }
      };
    });
    await client.waitForFunction(() => document.body.dataset.y === "1");
    for (const s of ["1", "2"]) {
      await speed.fill(s);
      await client.waitForFunction(min => Number(document.body.dataset.face) > min, Number(s) * 0.4);
    }
    await client.getByLabel("Reach", { exact: true }).check();
    await client.waitForFunction(() => Number(document.body.dataset.arm) < 0.98);
    if (client === page && process.env.CAPTURE) await page.screenshot({ path: "docs/assets/pose-after.png" });
    await client.getByRole("button", { name: "Ragdoll", exact: true }).click();
    await client.waitForFunction(() => Number(document.body.dataset.y) < 0.3);
    await client.getByRole("button", { name: "Recover", exact: true }).click();
    await client.waitForFunction(() => document.body.dataset.y === "1");
  }
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://127.0.0.1:" + address.port);
  await page.locator("#notice").filter({ hasText: "Ready" }).waitFor();
  await exercise(page);
  const download = page.waitForEvent("download");
  await page.click("#exportGame");
  await withGame(await (await download).path(), async url => {
    const clients = await Promise.all([browser.newPage(), browser.newPage()]);
    const moves: string[] = [];
    for (const client of clients)
      client.on("websocket", socket =>
        socket.on("framesent", ({ payload }) => {
          const { x, z } = JSON.parse(payload.toString());
          if (x || z) moves.push("move");
        }),
      );
    try {
      await Promise.all(
        clients.map(async client => {
          client.on("pageerror", error => errors.push(error.message));
          await client.goto(url);
          await client.locator("#score").filter({ hasText: /P[12]/ }).waitFor({ timeout: 60000 });
        }),
      );

      const scores = await Promise.all(clients.map(c => c.innerText("#score")));
      assert.deepEqual(scores.map(score => score.slice(0, 2)).sort(), ["P1", "P2"]);
      await Promise.all(clients.map(exercise));
      assert.deepEqual(moves, []);
      assert.deepEqual(await Promise.all(clients.map(c => c.innerText("#score"))), scores);
    } finally {
      await Promise.all(clients.map(c => c.close()));
    }
  });
  // Use the editor after export so the isolated controls probe cannot affect gameplay.
  assert.equal(
    await page.evaluate(async () => {
      const path = "/controls.js";
      const { controls } = await import(path);
      const input = controls(() => true);
      const speed = document.querySelector<HTMLInputElement>(".poses input");
      if (!speed) throw new Error("Missing speed input");
      for (const [type, key] of [
        ["keydown", "d"],
        ["keydown", "ArrowRight"],
        ["keyup", "ArrowRight"],
      ]) {
        speed.dispatchEvent(new KeyboardEvent(type ?? "", { key, bubbles: true }));
      }
      return input.move().x;
    }),
    1,
  );
  assert.deepEqual(errors, []);
  console.log(browser.version(), "Studio and two players passed");
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
