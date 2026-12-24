import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createHost, createRoomHost } from "../src/server/host.ts";
import { roomClientFiles } from "../src/server/client-files.ts";
import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright-core";
import { launchChrome } from "./chrome.ts";
import { checkFit, checkFitToWin } from "./template-fit.ts";
import { checkBoth, checkModules } from "./template-modules.ts";

const routes = {
  platformer: "dwdwdwdd",
  rpg: "asaasaa",
  shooter: "fafafdddfdf",
  survival: "fscfscfscfsf",
};
function pressTogether(page: Page, keys: string) {
  return page.evaluate(keys => {
    for (const key of keys) document.dispatchEvent(new KeyboardEvent("keydown", { key }));
  }, keys);
}

const browser = await launchChrome();
const root = mkdtempSync(join(tmpdir(), "simwren-export-"));
try {
  for (const [genre, route] of Object.entries(routes)) {
    const cwd = join(root, genre);
    execFileSync(process.execPath, ["dist/src/cli/bin.js", "create", cwd, "--template", genre]);
    execFileSync(
      "npm",
      [
        "install",
        "--offline",
        "--no-save",
        "--no-audit",
        "--ignore-scripts",
        resolve("node_modules/typescript"),
        resolve("node_modules/@types/node"),
      ],
      { cwd },
    );
    execFileSync("npm", ["run", "export"], { cwd });
    const file = join(root, genre + ".html");
    copyFileSync(join(cwd, "dist/play.html"), file);
    await checkBoth(browser, cwd, route, checkFitToWin);
    console.log(genre + " fits a landscape phone on the live page and in the exported file.");
    if (genre === "rpg") {
      execFileSync("npm", ["run", "build"], { cwd });
      const { game } = await import(pathToFileURL(join(cwd, "dist/game.js")).href);
      const { server, sockets, rooms } = createRoomHost(game, {
        ...roomClientFiles(),
        "/": ["text/html", join(cwd, "index.html")],
        "/client.js": ["text/javascript", join(cwd, "dist/client.js")],
      });
      const live = await browser.newPage();
      try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        assert(address && typeof address === "object");
        await live.goto("http://127.0.0.1:" + address.port);
        const press = (name: string) => live.getByRole("button", { name }).click();
        await press("Create room");
        await live.getByText(/HP 9/).waitFor({ timeout: 5000 });
        await checkFit(live, "rpg in a private room");
        await press("Room options");
        await press("End match");
        await press("End for everyone");
        // The second room runs on the same page, after the closed match disabled every button.
        await press("Create room");
        await live.locator("#reset:enabled").waitFor({ timeout: 5000 });
        await live.keyboard.press("d");
        await live.getByText(/Tonics 0/).waitFor({ timeout: 5000 });
        await live.keyboard.press("r");
        await live.getByText(/Tonics 1/).waitFor({ timeout: 5000 });
        // The host never reads these moves. After the reconnect, only the new press counts.
        const [socket] = sockets.clients;
        assert(socket);
        socket.pause();
        await pressTogether(live, "ddd");
        const admitted = once(sockets, "connection");
        socket.terminate();
        await admitted;
        await live.getByRole("button", { name: "Room options" }).waitFor({ timeout: 5000 });
        await live.locator("dialog[open]").waitFor({ state: "hidden", timeout: 5000 });
        await live.keyboard.press("a");
        await live.getByText(/Foe [0-4] HP/).waitFor({ timeout: 900 });
        assert.match(await live.locator("output").innerText(), /Tonics 1/);
      } finally {
        await live.close();
        await rooms.stop();
        sockets.close();
        server.close();
      }
    }
    if (genre === "shooter") {
      const rules = join(cwd, "game.ts");
      writeFileSync(rules, readFileSync(rules, "utf8").replace("budget: 14", "budget: 16"));
      execFileSync("npm", ["run", "build"], { cwd });
      const { game } = await import(pathToFileURL(join(cwd, "dist/game.js")).href);
      const { server, sockets } = createHost(game, {
        "/": ["text/html", join(cwd, "index.html")],
        "/client.js": ["text/javascript", join(cwd, "dist/client.js")],
        "/simwren-client.js": ["text/javascript", resolve("dist/src/client/connection.js")],
      });
      const live = await browser.newPage();
      const other = await browser.newPage();
      try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const address = server.address();
        assert(address && typeof address === "object");
        const url = "http://127.0.0.1:" + address.port;
        await live.goto(url);
        await live.getByText(/16 moves left/).waitFor({ timeout: 5000 });
        await other.goto(url);
        await other.getByText(/Solo seat in use/).waitFor({ timeout: 5000 });
        for (let left = 15; left >= 0; left--) {
          await live.keyboard.press("f");
          await live
            .locator("output")
            .filter({ hasText: ` · ${left} moves left` })
            .waitFor({ timeout: 5000 });
        }
        assert.match(await live.locator("output").innerText(), /Defeat/);
        await live.keyboard.press("r");
        await live.getByText(/16 moves left/).waitFor({ timeout: 5000 });
        // One task holds four presses, so they always share a tick of the host.
        for (let at = 0; at < route.length; at += 4) {
          await pressTogether(live, route.slice(at, at + 4));
          await live
            .locator("output")
            .filter({ hasText: `${16 - Math.min(at + 4, route.length)} moves left` })
            .waitFor({ timeout: 5000 });
        }
        assert.match(await live.locator("output").innerText(), /Victory!/);
      } finally {
        await live.close();
        await other.close();
        sockets.close();
        server.close();
      }
    }
    const key = { platformer: "d", survival: "f" }[genre];
    if (key) {
      await checkModules(browser, cwd, key);
      console.log(genre + " game and SDK modules passed on the live page and in the exported file.");
    }
    rmSync(cwd, { recursive: true });
    const page = await browser.newPage({
      offline: true,
      hasTouch: true,
      viewport: { width: 390, height: 844 },
    });
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", request => {
      if (/^https?:/.test(request.url())) errors.push(request.url());
    });
    await page.clock.install();
    await page.goto(pathToFileURL(file).href);
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000));
    const status = page.locator("output");
    const first = await status.innerText();
    assert(!first.includes("Connecting"), errors.join("\n"));
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    if (genre === "rpg" && process.env.TEMPLATE_SCREENSHOT) {
      await page.setViewportSize({ width: 960, height: 720 });
      await page.screenshot({ path: "docs/assets/templates-rpg-after.png" });
      await page.setViewportSize({ width: 390, height: 844 });
    }
    if (genre === "platformer") {
      const actor = () =>
        page
          .locator("canvas")
          .evaluate(c =>
            Array.from((c as HTMLCanvasElement).getContext("2d")?.getImageData(1, 123, 30, 27).data ?? []),
          );
      const right = await actor();
      await page.keyboard.press("a");
      await page.clock.runFor(150);
      assert.notDeepEqual(await actor(), right);
      await page.keyboard.press("r");
      await page.clock.runFor(150);
    }
    if (genre === "rpg") {
      await page.keyboard.press("d");
      await page.clock.runFor(150);
      assert.match(await status.innerText(), /HP 7 · Tonics 0/);
      const tonic = page.getByRole("button", { name: /D$/ });
      assert(await tonic.isDisabled());
      await page.keyboard.press("a");
      await page.keyboard.press("d");
      await page.clock.runFor(150);
      assert.match(await status.innerText(), /Foe 2 HP/);
      await page.keyboard.press("r");
      await page.clock.runFor(150);
      assert(await tonic.isEnabled());
    }
    if (genre === "survival") {
      const stoke = page.getByRole("button", { name: "Stoke" });
      await stoke.focus();
      await page.keyboard.press("Enter");
      await page.clock.runFor(150);
      assert.match(await status.innerText(), /Wood 0/);
      assert(await stoke.isDisabled());
      // The focus moves to the first action that works.
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Fish · F");
      // The wood is on its way when the second key arrives.
      await pressTogether(page, "cs");
      await page.clock.runFor(150);
      assert(await stoke.isEnabled());
      await page.clock.runFor(150);
      assert.match(await status.innerText(), /Hour 3\/12 .* Wood 1/);
      await page.keyboard.press("r");
      await page.clock.runFor(150);
    }
    for (const key of route) {
      await page.keyboard.press(key);
      await page.clock.runFor(350);
    }
    assert.match(await status.innerText(), /Victory!/);
    await page.locator("#reset").tap();
    await page.clock.runFor(150);
    assert.equal(await status.innerText(), first);
    // The platformer ignores a press in the air, so only the other routes work without a wait.
    if (genre !== "platformer") {
      const won = async (keys: string) => {
        for (const key of keys) {
          await page.keyboard.press(key);
          await page.clock.runFor(80);
        }
        await page.clock.runFor(450);
        return (await status.innerText()).includes("Victory!");
      };
      assert(await won(route), `${genre} lost a quick press`);
      // Restart drops the presses that still wait.
      await page.keyboard.press("r");
      await page.clock.runFor(150);
      for (const key of route.slice(0, 4)) await page.keyboard.press(key);
      await page.keyboard.press("r");
      await page.clock.runFor(450);
      assert.equal(await status.innerText(), first);
      assert(await won(route), `${genre} lost a press after a restart`);
      await page.keyboard.press("r");
      await page.clock.runFor(150);
    }
    await page.locator("nav button").last().tap();
    await page.clock.runFor(350);
    assert.notEqual(await status.innerText(), first);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(genre + " offline win and touch reset passed.");
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
