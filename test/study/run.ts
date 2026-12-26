import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { cpus, totalmem, release, availableParallelism } from "node:os";
import { execFileSync } from "node:child_process";
import type { Page } from "playwright-core";
import { launchChrome } from "../chrome.ts";
import { createStudioHost } from "../../examples/studio/serve.ts";
import {
  deadline,
  compare,
  evaluate,
  fixture,
  phases,
  scoreSession,
  tasks,
  version,
  type Task,
  type Trial,
} from "./protocol.ts";
import { readExport } from "../../examples/studio/read.ts";

async function trial(page: Page, url: string, task: Task, phase: Trial["phase"]): Promise<Trial> {
  let pageError = false;
  page.on("pageerror", () => {
    pageError = true;
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  let transferBytes = 0;
  cdp.on("Network.loadingFinished", e => {
    transferBytes += e.encodedDataLength;
  });
  let failure: Trial["failure"] = "load";
  const start = performance.now();
  const base = () => ({ task, phase, authorMs: performance.now() - start, interventions: 0 });
  let timing: ReturnType<typeof base> | undefined;
  try {
    await page.goto(url);
    await page.locator("#draft").filter({ hasText: "Autosave ready" }).waitFor();
    failure = "edit";
    if (task === "fork") await page.click("#copyLevel");
    await page.fill("#name", tasks[task].name);
    await page.locator("#name").blur();
    if (task === "fork") await page.click("#startLevel");
    failure = "download";
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("#saveProject")]);
    const saved = JSON.parse(await readFile(await file.path(), "utf8"));
    timing = base();

    const result = evaluate(task, saved);
    if (result.failure) return { ...timing, ...result };
    try {
      await page.click("#test");
      await page.locator("#stop").waitFor();
      const frameMs = await deadline(
        page.evaluate(async () => {
          const { Scene } = await import("three");
          // This fresh page closes after the sample. Count actual Three passes, even on slow displays.
          return new Promise<number>(resolve => {
            let start = 0,
              total = 0,
              count = 0;
            Scene.prototype.onBeforeRender = () => {
              start = performance.now();
            };
            Scene.prototype.onAfterRender = () => {
              total += performance.now() - start;
              if (++count === 30) resolve(total / count);
            };
            // A still level draws nothing, so walk left and right.
            const press = (type: string, code: string) =>
              document.body.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true }));
            let code = "ArrowLeft";
            setInterval(() => {
              press("keyup", code);
              code = code === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
              press("keydown", code);
            }, 250);
          });
        }),
        20000,
      );
      const { usedSize: heapBytes } = await deadline(cdp.send("Runtime.getHeapUsage"), 5000);
      if (pageError) throw new Error("Playtest error");
      return { ...timing, ...result, heapBytes, transferBytes, frameMs };
    } catch {
      return { ...timing, ...result, measurementFailed: true };
    }
  } catch {
    return { ...(timing ?? base()), failure };
  } finally {
    await deadline(cdp.detach(), 3000).catch(() => {});
  }
}

async function pair(task: Task) {
  const { server, sockets } = createStudioHost(fixture(task));
  const browser = await launchChrome({
    args: ["--enable-unsafe-swiftshader"],
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Studio did not bind");
    const url = `http://127.0.0.1:${address.port}`;
    const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
    const rows: Trial[] = [];
    for (const phase of phases) {
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.addInitScript(() => localStorage.clear());
      rows.push(await trial(page, url, task, phase));
      await deadline(page.close(), 3000).catch(() => {});
    }
    return { rows, browser: browser.version() };
  } finally {
    await browser.close();
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  }
}
const [mode = "rename", arg, ...extra] = process.argv.slice(2);
const rows: Trial[] = [];
let browser: string | undefined;
let cohort = "script";
if (mode === "fixture" && (arg === "rename" || arg === "fork") && !extra.length) {
  console.log(JSON.stringify(fixture(arg)));
  process.exit(0);
}
if (mode === "sessions" && arg && !extra.length) {
  let data: unknown;
  try {
    data = readExport(arg);
  } catch {
    throw new Error("Expected valid session JSON up to 4 MiB");
  }
  if (
    !data ||
    typeof data !== "object" ||
    !("version" in data) ||
    !("cohort" in data) ||
    !("rows" in data) ||
    typeof data.cohort !== "string"
  )
    throw new Error("Invalid session envelope");
  if (
    data?.version !== version ||
    !["agent", "human"].includes(data.cohort) ||
    !Array.isArray(data.rows) ||
    !data.rows.length ||
    data.rows.length > 500
  )
    throw new Error(`Expected 1–500 version ${version} sessions for one agent or human cohort`);
  cohort = data.cohort;
  for (const row of data.rows) rows.push(scoreSession(row));
} else if ((mode === "rename" || mode === "fork") && !extra.length && /^([1-9]|10)$/.test(arg ?? "3")) {
  for (let i = 0; i < Number(arg ?? 3); i++) {
    const run = await pair(mode);
    browser = run.browser;
    rows.push(...run.rows);
  }
} else throw new Error("Use rename or fork [1–10 pairs], or sessions <file>");
const fixtures = [...new Set(rows.map(row => row.task))].map(task => {
  fixture(task);
  return {
    task,
    ...tasks[task],
  };
});
const machine = {
  cpu: cpus()[0]?.model,
  parallelism: availableParallelism(),
  ramBytes: totalmem(),
  os: process.platform,
  release: release(),
  arch: process.arch,
};
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const playwright = JSON.parse(await readFile("node_modules/playwright-core/package.json", "utf8")).version;
console.log(
  JSON.stringify(
    {
      version,
      cohort,
      revision,
      fixtures,
      evaluator: { machine, node: process.version, playwright, browser },
      rows,
      comparison: compare(rows),
    },
    null,
    2,
  ),
);
if (cohort === "script" && rows.some(t => t.failure || t.measurementFailed)) process.exitCode = 1;
