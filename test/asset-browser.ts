import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Browser } from "playwright-core";
import { writeMedia } from "../examples/assets/media.ts";
import { launchChrome } from "./chrome.ts";

/** Turn a generated Last Light project into the asset example with synthetic media. */
export function addAssetExample(directory: string) {
  writeMedia(directory);
  for (const file of ["assets.json", "client.ts", "index.html"]) {
    copyFileSync(join("examples/assets", file), join(directory, file));
  }
}

const undeclared = ["/assets/hero", "/assets/wren.png", "/assets.json", "/assets/../assets.json"];

/** The game goes on when an asset or the whole list does not load, or without Web Audio. */
async function checkMissingAssets(browser: Browser, url: string) {
  const notice = "Some art or sound did not load. The game continues without it.";
  for (const path of ["/assets/chime", "/assets/lamps", "/simwren-assets.json", null]) {
    const context = await browser.newContext();
    try {
      const pages = [await context.newPage(), await context.newPage()] as const;
      const errors: string[] = [];
      for (const page of pages) {
        page.setDefaultTimeout(10_000);
        page.on("pageerror", error => errors.push(error.message));
        if (path) await page.route(`**${path}`, route => route.fulfill({ status: 404, body: "" }));
        else await page.addInitScript(() => Reflect.deleteProperty(window, "AudioContext"));
        await page.goto(url);
      }
      const [first, second] = pages;
      const tail = path ? ` · ${notice}` : "";
      await first.getByText(`Player 1 · Your turn${tail}`, { exact: true }).waitFor();
      await first.getByRole("button", { name: "Take 2" }).click();
      await second.getByText(`Player 2 · Your turn${tail}`, { exact: true }).waitFor();
      await second.getByText("9 lights left").waitFor();
      // The other assets still draw.
      const wren = () => {
        const ctx = document.querySelector("canvas")?.getContext("2d");
        return ctx?.getImageData(36, 44, 1, 1).data[3] === 255;
      };
      if (path !== "/simwren-assets.json") await second.waitForFunction(wren);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
}

/** Load all four asset types in one page, check their contents, release them and request undeclared paths. */
export async function checkAssets(browser: Browser, url: string, solo: boolean) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors: string[] = [];
  page.setDefaultTimeout(10_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    const source = new URL(message.location().url || url).pathname;
    if (message.type() === "error" && !undeclared.includes(source)) errors.push(message.text());
  });
  try {
    await page.goto(url);
    if (solo) {
      await page.getByText("Player 1 · Open a second tab to play.").waitFor();
      // The example joins first and draws the lamps when they arrive.
      await page.waitForFunction(() => {
        const ctx = document.querySelector("canvas")?.getContext("2d");
        return String(ctx?.getImageData(104, 40, 1, 1).data) === "196,120,40,255";
      });
    }
    const result = await page.evaluate(async paths => {
      const entry = "simwren/assets";
      const { openAssets }: typeof import("../src/client/assets.ts") = await import(entry);
      const assets = await openAssets();
      const image = await assets.image("wren");
      const sheet = await assets.sheet("lamps");
      const face = await assets.font("star");
      const clip = await assets.audio("chime");
      const size = [image.width, image.height];
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
      ctx.drawImage(image, 0, 0);
      const wren = Array.from(ctx.getImageData(14, 18, 1, 1).data);
      ctx.clearRect(0, 0, 32, 32);
      const { x, y, width, height } = sheet.frame(3);
      ctx.drawImage(sheet.image, x, y, width, height, 0, 0, width, height);
      const lamp = Array.from(ctx.getImageData(8, 8, 1, 1).data);
      ctx.font = '100px "Last Light Icons", monospace';
      const starWidth = Math.round(ctx.measureText("✦").width);
      let missing = "";
      try {
        await assets.image("hero");
      } catch (error) {
        missing = (error as { code: string }).code;
      }
      // A family that is not a CSS identifier, such as one that starts with a digit, still loads.
      let digits: unknown[] = [];
      if (assets.names.includes("digits")) {
        const digitFace = await assets.font("digits");
        ctx.font = '100px "8bit Icons", monospace';
        digits = [digitFace.status, Math.round(ctx.measureText("✦").width)];
      }
      const statuses = await Promise.all(paths.map(path => fetch(path).then(response => response.status)));
      assets.release();
      return {
        names: assets.names,
        size,
        frames: [sheet.columns, sheet.rows, sheet.count],
        wren,
        lamp,
        font: [face.family, face.status, starWidth, document.fonts.has(face)],
        audio: [Math.round(clip.duration * 1000), clip.numberOfChannels],
        missing,
        digits,
        statuses,
        released: [image.width, sheet.image.width],
      };
    }, undeclared);
    const extra = result.names.includes("digits");
    assert.deepEqual(result, {
      names: ["wren", "lamps", "star", "chime", ...(extra ? ["digits"] : [])],
      size: [32, 32],
      frames: [4, 1, 4],
      wren: [150, 98, 60, 255],
      lamp: [255, 236, 170, 255],
      font: ["Last Light Icons", "loaded", 70, false],
      audio: [250, 1],
      missing: "missing",
      digits: extra ? ["loaded", 70] : [],
      statuses: undeclared.map(() => 404),
      released: [0, 0],
    });
    if (solo) {
      // The example keeps its assets for the back-forward cache and releases them on a real unload.
      const fonts = await page.evaluate(() => {
        const has = () => [...document.fonts].some(face => face.family.includes("Last Light Icons"));
        const before = has();
        dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        const cached = has();
        dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
        return [before, cached, has()];
      });
      assert.deepEqual(fonts, [true, true, false]);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

/** Generate a game, add the example assets and open it through simwren dev and simwren rooms. */
export async function assetGame(browser: Browser) {
  const root = mkdtempSync(join(tmpdir(), "simwren assets "));
  const cwd = join(root, "asset game");
  const flags = { encoding: "utf8", timeout: 45000 } as const;
  try {
    execFileSync(process.execPath, ["dist/src/cli/bin.js", "create", cwd, "--json"], flags);
    const npm = process.env.npm_execpath;
    execFileSync(
      npm ? process.execPath : "npm",
      [
        ...(npm ? [npm] : []),
        "install",
        "--offline",
        "--no-save",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        ...["typescript", "@types/node"].map(pkg => resolve("node_modules", pkg)),
      ],
      { ...flags, cwd },
    );
    addAssetExample(cwd);
    // Add a font whose family starts with a digit. FontFace parses an unquoted family as CSS.
    const list = JSON.parse(readFileSync(join(cwd, "assets.json"), "utf8"));
    list.assets.push({ name: "digits", type: "font", file: "assets/star.ttf", family: "8bit Icons" });
    writeFileSync(join(cwd, "assets.json"), JSON.stringify(list));
    for (const command of ["dev", "rooms"]) {
      const child = spawn(join(cwd, "node_modules/.bin/simwren"), [command, "--port", "0", "--json"], {
        cwd,
      });
      const exited = once(child, "close");
      let stderr = "";
      child.stderr.on("data", chunk => {
        stderr += chunk;
      });
      try {
        const lines = createInterface({ input: child.stdout });
        const [line] = await Promise.race([
          once(lines, "line", { signal: AbortSignal.timeout(45000) }),
          exited.then(() => assert.fail(stderr)),
        ]);
        const url = `http://127.0.0.1:${JSON.parse(line).port}/`;
        await checkAssets(browser, url, command === "dev");
        if (command === "dev") await checkMissingAssets(browser, url);
      } finally {
        child.kill("SIGTERM");
        await exited;
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const browser = await launchChrome();
  try {
    await assetGame(browser);
    console.log("Declared assets passed through dev and private rooms.");
  } finally {
    await browser.close();
  }
}
