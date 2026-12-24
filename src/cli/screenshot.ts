import { assetFailure, compileProject } from "./project.ts";
import { readAssetList } from "../server/assets.ts";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Browser } from "playwright-core";
import type { Command, CommandResult } from "./cli.ts";
import { oneLine, pageError, pageErrorLimits, type PageEvent, pagePlace } from "../devtools/model.ts";
import { printDetail, readTrace } from "./commands.ts";
import type { CaptureInput, RecordedView } from "./screenshot-host.ts";
import { publishPrivateFile } from "../trace-file.ts";

function dimension(input: string | undefined, fallback: number) {
  if (input === undefined) return fallback;
  if (!/^[1-9]\d{1,3}$/.test(input)) return;
  const value = Number(input);
  if (value >= 240 && value <= 2560) return value;
}

/** Read only the selected state, so the rest of the trace never reaches the host or the page. */
function recordedView(options: ReadonlyMap<string, string>): RecordedView | CommandResult | undefined {
  const usage = (reason: string, nextStep: string) => ({
    ok: false as const,
    code: "usage",
    reason,
    nextStep,
  });
  const file = options.get("trace");
  if (file === undefined) {
    return options.has("tick") || options.has("slot")
      ? usage("Use --tick and --slot only with --trace.", "Add --trace FILE or omit them.")
      : undefined;
  }
  for (const key of ["tick", "slot"]) {
    const value = options.get(key);
    if (value !== undefined && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))))
      return usage(`Invalid --${key}.`, `Provide a non-negative integer such as --${key} 0.`);
  }
  const data = readTrace(file);
  if (!data.ok) return data;
  const { gameId, steps, initialState } = data.trace;
  const tick = Number(options.get("tick") ?? steps.length);
  if (tick > steps.length)
    return usage(`Cannot draw tick ${tick}.`, `Choose a tick from 0 to ${steps.length}.`);
  const state = tick ? steps[tick - 1]?.expectedState : initialState;
  return { gameId, state, tick, slot: Number(options.get("slot") ?? 0) };
}

export const screenshot: Command = {
  name: "screenshot",
  help: [
    "screenshot FILE.png [--trace TRACE [--tick N] [--slot N]] [--width PX] [--height PX] [--json]",
    "Save the local player's view. Default 1280×720. Range 240–2560.",
    "--trace draws a recorded state instead of a new match. Defaults to its last tick and slot 0.",
  ].join("\n    "),
  argument: "a new PNG file",
  options: ["width", "height", "trace", "tick", "slot"],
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
    const view = recordedView(options);
    if (view && "ok" in view) return view;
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
    const worker = new Worker(new URL("./screenshot-host.js", import.meta.url), {
      stdout: true,
      workerData: { view, modules: build.client } satisfies CaptureInput,
    });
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
          capture(browser, ready.port, width, height, ready.frame),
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
        return {
          ok: true,
          file: argument,
          width,
          height,
          ...(view ? { tick: view.tick, slot: view.slot } : {}),
        };
      } finally {
        await browser.close();
      }
    } catch (error) {
      // The text can hold private state, so the JSON result leaves it out.
      if (error instanceof PageFailure) printDetail(error.message);
      return {
        ok: false,
        code: "screenshot",
        reason: "Cannot render the local game.",
        nextStep: view
          ? "Check that the current client can draw the recorded state."
          : "Run simwren dev and check the first player draw and room connection.",
      };
    } finally {
      await worker.terminate();
    }
  },
};

/** The page reported an error. The message names the cause for stderr. */
class PageFailure extends Error {}

async function capture(browser: Browser, port: number, width: number, height: number, frame?: string) {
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
  // The first page error ends the capture, because the first draw may never come.
  let stop: (error: PageFailure) => void = () => {};
  const stopped = new Promise<never>((_, reject) => {
    stop = reject;
  });
  // The page can also fail outside the race below.
  stopped.catch(() => {});
  const fail = (event: PageEvent) => {
    const error = pageError(event, origin);
    const text = error?.message ?? oneLine(String(event.reason ?? event.message), pageErrorLimits.message);
    const place = error && pagePlace(error);
    stop(new PageFailure(`Page error: ${text}${place ? `\n    at ${place}` : ""}`));
  };
  page.on("pageerror", error => fail({ reason: error }));
  page.on("console", message => {
    const { url, lineNumber, columnNumber } = message.location();
    if (message.type() !== "error" || url === origin + "/favicon.ico") return;
    // Playwright counts from zero here. A failed request has no line.
    const line = lineNumber || columnNumber ? lineNumber + 1 : 0;
    fail({ message: message.text(), filename: url, lineno: line, colno: columnNumber + 1 });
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
    if (frame !== undefined) {
      // Draw the recorded view. The page never joins the room, so no later tick can replace it.
      snapshot = true;
      route.send(frame);
      return;
    }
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
  return Promise.race([draw(), stopped]);

  async function draw() {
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
}
