import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Browser } from "playwright-core";
import type { Command } from "./cli.ts";
import { publishPrivateFile } from "../trace-file.ts";
import { startDevHost } from "../dev.ts";
import { prepareProject } from "./project.ts";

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
    const build = await prepareProject();
    if (!build.ok) return build;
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
    try {
      const host = await startDevHost(build.project);
      // A single deadline covers navigation, the initial snapshot, fonts and image capture.
      const timer = setTimeout(() => {
        void browser.close().catch(() => {});
      }, 12000);
      try {
        const png = await capture(browser, host.port, width, height);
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
        clearTimeout(timer);
        await host.close();
      }
    } catch {
      return {
        ok: false,
        code: "screenshot",
        reason: "Cannot render the local game.",
        nextStep: "Run simwren dev and check the page and its room connection.",
      };
    } finally {
      await browser.close();
    }
  },
};

async function capture(browser: Browser, port: number, width: number, height: number) {
  const origin = `http://127.0.0.1:${port}`;
  const context = await browser.newContext({
    viewport: { width, height },
    serviceWorkers: "block",
    acceptDownloads: false,
  });
  const page = await context.newPage();
  const socketURL = `ws://127.0.0.1:${port}/play`;
  page.setDefaultTimeout(10000);
  let failed = false;
  page.on("pageerror", () => {
    failed = true;
  });
  page.on("console", message => {
    if (message.type() === "error") failed = true;
  });
  await context.routeWebSocket(
    url => url.href !== socketURL,
    route => {
      failed = true;
      return route.close();
    },
  );
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    failed = true;
    return route.abort();
  });
  const connected = page
    .waitForEvent("websocket", { predicate: socket => socket.url() === socketURL })
    .then(socket => socket.waitForEvent("framereceived", { timeout: 10000 }));
  const [response] = await Promise.all([page.goto(origin + "/"), connected]);
  if (!response?.ok()) throw new Error("Page failed");
  // Give the application a paint after the first room message.
  await page.waitForFunction(() => document.fonts.status === "loaded");
  const image = await page.screenshot({ type: "png", animations: "disabled" });
  if (failed || page.url() !== origin + "/") throw new Error("Render failed");
  return image;
}
