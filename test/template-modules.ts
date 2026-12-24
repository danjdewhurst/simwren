import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import type { Browser, Page } from "playwright-core";
import { recordTones, tones } from "./tone-browser.ts";

const bin = resolve("dist/src/cli/bin.js");

function edit(file: string, changes: [from: string, to: string][]) {
  let source = readFileSync(file, "utf8");
  for (const [from, to] of changes) {
    assert(source.includes(from), `${file}: ${from}`);
    source = source.replace(from, () => to);
  }
  writeFileSync(file, source);
}

/** Draw a random number in the rules, play a tone on T and use each other browser module in the client. */
function addModules(cwd: string) {
  edit(join(cwd, "game.ts"), [
    ["import type", 'import { createRandom } from "simwren/random";\nimport type'],
    ["return { result:", "return { lucky: createRandom(7).integer(1000), result:"],
  ]);
  edit(join(cwd, "client.ts"), [
    [
      "import { connect }",
      `import { tone } from "simwren/audio";
import { command, integer } from "simwren/input";
import { findRoute } from "simwren/level";
import { createPredictor } from "simwren/predict";
import { frameAt } from "simwren/ui";
import { connect }`,
    ],
    [
      "const { state, ack = sent } = snapshot;",
      `const { ack = sent } = snapshot;
      display.receive(snapshot, performance.now());
      const state = display.view(performance.now()) ?? snapshot.state;
      document.title = snapshot.tick + "/" + snapshot.ack;`,
    ],
    ["const info = draw(state);", 'const info = draw(state) + " · Lucky " + state.lucky;'],
    [
      "export function play(",
      `const display = createPredictor<State, Move>({ tickMs: 100 });
const steps = findRoute(0, { goal: x => x === 3, key: String, steps: x => [x + 1], limit: 9 });
document.body.dataset.modules = JSON.stringify([
  steps,
  command({ x: integer(0, 3) }).accepts({ x: 3 }),
  frameAt({ frames: [4, 9], fps: 10 }, 150),
]);
let sound: AudioContext | undefined;
document.addEventListener("keydown", async event => {
  if (event.key !== "t") return;
  sound ??= new AudioContext();
  await sound.resume();
  tone(sound.destination, { from: 660, seconds: 0.1 });
});

export function play(`,
    ],
  ]);
}

async function checkPage(page: Page, url: string, key: string) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript(recordTones);
  await page.goto(url);
  const status = page.locator("output");
  try {
    await status.filter({ hasText: "Lucky 11" }).waitFor({ timeout: 5000 });
  } catch (cause) {
    throw new Error(`${url} shows "${await status.innerText()}". ${errors.join("\n")}`, { cause });
  }
  const first = await status.innerText();
  assert.equal(await page.evaluate(() => document.body.dataset.modules), "[[1,2,3],true,9]");
  await page.keyboard.press(key);
  // The predictor needs a new snapshot each tick and the acknowledgement of the command.
  await page.waitForFunction(() => /^[1-9]\d*\/1$/.test(document.title), undefined, { timeout: 5000 });
  await page.waitForFunction(text => document.querySelector("output")?.textContent !== text, first);
  await page.keyboard.press("t");
  await page.waitForFunction(() => window.tones.length === 1, undefined, { timeout: 5000 });
  assert.deepEqual(
    (await tones(page)).map(({ from, seconds }) => ({ from, seconds })),
    [{ from: 660, seconds: 0.1 }],
  );
  assert.deepEqual(errors, []);
}

/** Import SDK modules in an installed solo game. Check the page from `simwren dev` and the exported file. */
export async function checkModules(browser: Browser, cwd: string, key: string) {
  addModules(cwd);
  execFileSync("npm", ["run", "export"], { cwd });
  const file = cwd + "-modules.html";
  copyFileSync(join(cwd, "dist/play.html"), file);
  const child = spawn(process.execPath, [bin, "dev", "--port", "0", "--json"], {
    cwd,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "close");
  try {
    const [line] = await once(createInterface({ input: child.stdout }), "line", {
      signal: AbortSignal.timeout(30000),
    });
    const urls = [`http://127.0.0.1:${JSON.parse(line).port}`, pathToFileURL(file).href];
    const results = await Promise.allSettled(
      urls.map(async url => {
        const context = await browser.newContext({ offline: url.startsWith("file:") });
        try {
          await checkPage(await context.newPage(), url, key);
        } finally {
          await context.close();
        }
      }),
    );
    // Report the live page and the file together. They can fail for different reasons.
    const failures = results.flatMap(result => (result.status === "rejected" ? [result.reason] : []));
    if (failures.length) throw new AggregateError(failures, "SDK modules failed in a solo game.");
  } finally {
    child.kill();
    await exited;
  }
}
