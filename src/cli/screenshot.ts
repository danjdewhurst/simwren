import { assetFailure, compileProject } from "./project.ts";
import { readAssetList } from "../server/assets.ts";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Browser } from "playwright-core";
import type { Command } from "./cli.ts";
import { publishPrivateFile } from "../trace-file.ts";

function dimension(input: string | undefined, fallback: number) {
  if (input === undefined) return fallback;
  if (!/^[1-9]\d{1,3}$/.test(input)) return;
  const value = Number(input);
  if (value >= 240 && value <= 2560) return value;
}

export const screenshot: Command = {
  name: "screenshot",
  help: "screenshot FILE.png [--width PX] [--height PX] [--json]\n    Save the local player's view. Default 1280×720. Range 240–2560.",
  argument: "a new PNG file",
  options: ["width", "height"],
  async run({ argument, options }) {
    const width = dimension(options.get("width"), 1280);
    const height = dimension(options.get("height"), 720);
    if (!width || !height || !argument.toLowerCase().endsWith(".png")) {
      return {
        ok: false,
        code: "usage",
        reason: "Invalid image path or dimensions.",
        nextStep: "Supply a new .png path and dimensions of 240–2560 pixels.",
      };
    }
    const build = await compileProject();
    if (!build.ok) return build;
    // Report an invalid asset list like check, dev and rooms, before the host or Chromium starts.
    try {
      readAssetList();
    } catch (error) {
      const failure = assetFailure(error);
      if (failure) return failure;
      throw error;
    }
    // Run the ephemeral host in a worker. Errors from a room timer or a player view
    // must fail this command without taking down its JSON output.
    const worker = new Worker(new URL("./screenshot-host.js", import.meta.url), { stdout: true });
    worker.stdout.pipe(process.stderr, { end: false });
    const stopped = new Promise<never>((_, reject) => {
      worker.once("error", reject);
      worker.once("exit", () => reject(new Error("Room stopped")));
    });
    try {
      const [ready] = await Promise.race([once(worker, "message"), stopped]);
      if (!ready.ok) return ready;
      let browser: Browser;
      try {
        const local = createRequire(resolve("package.json"));
        const { chromium }: typeof import("playwright-core") = local("playwright-core");
        browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, timeout: 10000 });
      } catch {
        return {
          ok: false,
          code: "browser",
          reason: "Cannot launch Chromium.",
          nextStep: "Install playwright-core in the project and set CHROME_PATH to Chrome or Chromium.",
        };
      }
      const deadline = performance.now() + 12000;
      const timeout = AbortSignal.timeout(12000);
      try {
        const png = await Promise.race([
          capture(browser, ready.port, width, height),
          stopped,
          once(timeout, "abort").then(() => {
            throw new Error("Render timed out");
          }),
        ]);
        if (performance.now() >= deadline || worker.threadId === -1) throw new Error("Capture expired");
        try {
          publishPrivateFile(argument, png);
        } catch {
          return {
            ok: false,
            code: "write",
            reason: "Cannot save screenshot.",
            nextStep: "Choose a new PNG file in an existing private directory with hard link support.",
          };
        }
        return { ok: true, file: argument, width, height };
      } finally {
        await browser.close();
      }
    } catch {
      return {
        ok: false,
        code: "screenshot",
        reason: "Cannot render the local game.",
        nextStep: "Run simwren dev and check the first player draw and room connection.",
      };
    } finally {
      await worker.terminate();
    }
  },
};

async function capture(browser: Browser, port: number, width: number, height: number) {
  const origin = "http://127.0.0.1:" + port;
  const context = await browser.newContext({
    viewport: { width, height },
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  const page = await context.newPage();
  const socketURL = "ws://127.0.0.1:" + port + "/play";
  page.setDefaultTimeout(10000);
  let failed = false;
  page.on("pageerror", () => {
    failed = true;
  });
  page.on("console", message => {
    if (message.type() === "error" && message.location().url !== origin + "/favicon.ico") failed = true;
  });
  await page.addInitScript(() => {
    window.addEventListener(
      "simwren:draw",
      () => document.documentElement.setAttribute("data-simwren-drawn", ""),
      { once: true },
    );
  });
  let connected = false;
  let snapshot = false;
  await context.routeWebSocket("**/*", route => {
    if (connected || route.url() !== socketURL) {
      failed = true;
      return route.close();
    }
    connected = true;
    route.onClose(() => {
      failed = true;
    });
    const server = route.connectToServer();
    server.onClose(() => {
      failed = true;
    });
    server.onMessage(message => {
      // Hold the view on this single player's first frame even in real-time games.
      if (snapshot) return;
      try {
        const frame = JSON.parse(message.toString());
        if (frame.slot !== 0 || frame.connected?.[0] !== true || frame.connected.slice(1).some(Boolean))
          throw new Error();
        snapshot = true;
        route.send(message);
      } catch {
        failed = true;
      }
    });
  });
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.href === origin + "/favicon.ico") return route.fulfill({ status: 204 });
    if (url.origin === origin) return route.continue();
    failed = true;
    return route.abort();
  });
  const response = await page.goto(origin + "/");
  if (!response?.ok()) throw new Error("Page failed");
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-simwren-drawn"));
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  const image = await page.screenshot({ type: "png", animations: "disabled" });
  if (failed || !snapshot || page.url() !== origin + "/") throw new Error("Render failed");
  return image;
}
