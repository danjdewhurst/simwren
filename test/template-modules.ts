import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import type { Browser, Page } from "playwright-core";
import { chromePath } from "./chrome.ts";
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

/** Step the game's own rules in the client before each command. The rules load a nested module that uses physics. */
function addPrediction(cwd: string) {
  mkdirSync(join(cwd, "rules"));
  writeFileSync(
    join(cwd, "rules/fall.ts"),
    `import { stepBodies } from "simwren/physics";
export const fall = () => stepBodies([{ x: 0, y: 0, width: 1, height: 1, vx: 0, vy: 0 }], { gravity: 2 }).bodies[0]?.y;
`,
  );
  // Two files with the same code are two modules, each with its own count.
  for (const name of ["one", "two"])
    writeFileSync(join(cwd, `rules/${name}.ts`), "let calls = 0;\nexport const count = () => ++calls;\n");
  edit(join(cwd, "game.ts"), [["import type", 'export { fall } from "./rules/fall.ts";\nimport type']]);
  edit(join(cwd, "client.ts"), [
    [
      "import { connect }",
      `import { fall, game } from "./game.ts";
import { count as one } from "./rules/one.ts";
import { count as two } from "./rules/two.ts";
import { connect }`,
    ],
    [
      "sent = room.send(move) || 0;",
      "predicted = game.step(latest, [move]);\n    sent = room.send(move) || 0;",
    ],
    [
      "const { state, ack = sent } = snapshot;",
      `const { state, ack = sent } = snapshot;
      latest = state;
      if (predicted && ack >= sent) {
        document.body.dataset.rules = JSON.stringify([fall(), predicted, state, one(), two(), 'from "./game.js"']);
        predicted = undefined;
      }`,
    ],
    [
      "export function play(",
      "let latest = game.initial();\nlet predicted: State | undefined;\nexport function play(",
    ],
  ]);
}

async function checkPrediction(page: Page, url: string, key: string) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  try {
    await page.waitForFunction(() => document.querySelector("nav button:enabled"), undefined, {
      timeout: 5000,
    });
  } catch (cause) {
    throw new Error(`${url} did not start. ${errors.join("\n")}`, { cause });
  }
  await page.keyboard.press(key);
  await page.waitForFunction(() => document.body.dataset.rules, undefined, { timeout: 5000 });
  const [fall, predicted, state, ...rest] = JSON.parse(
    (await page.evaluate(() => document.body.dataset.rules)) ?? "[]",
  );
  assert.equal(fall, 2);
  assert.deepEqual(predicted, state);
  // The export changes import statements and no other text.
  assert.deepEqual(rest, [1, 1, 'from "./game.js"']);
  assert.deepEqual(errors, []);
}

/** Draw a new match and a recorded one. Both pages load the rules. */
function checkScreenshots(cwd: string) {
  symlinkSync(resolve("node_modules/playwright-core"), join(cwd, "node_modules/playwright-core"), "junction");
  const run = (...args: string[]) => {
    const { status, stderr } = spawnSync(process.execPath, [bin, ...args, "--json"], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, CHROME_PATH: chromePath() },
      timeout: 60000,
    });
    assert.equal(status, 0, stderr);
    assert.doesNotMatch(stderr, /Warning/);
  };
  run("playtest", "--record", "rules.json");
  run("screenshot", "rules-live.png");
  run("screenshot", "rules-trace.png", "--trace", "rules.json");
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

/** Import the game rules, then SDK modules, in the client of an installed solo game. */
export async function checkModules(browser: Browser, cwd: string, key: string) {
  const sources = ["game.ts", "client.ts"].map(
    name => [name, readFileSync(join(cwd, name), "utf8")] as const,
  );
  addPrediction(cwd);
  await checkBoth(browser, cwd, key, checkPrediction);
  checkScreenshots(cwd);
  for (const [name, source] of sources) writeFileSync(join(cwd, name), source);
  addModules(cwd);
  await checkBoth(browser, cwd, key, checkPage);
}

/** Check the page from `simwren dev` and the exported file. */
export async function checkBoth(browser: Browser, cwd: string, key: string, check: typeof checkPage) {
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
        const context = await browser.newContext({ hasTouch: true, offline: url.startsWith("file:") });
        try {
          await check(await context.newPage(), url, key);
        } finally {
          await context.close();
        }
      }),
    );
    // Report the live page and the file together. They can fail for different reasons.
    const failures = results.flatMap(result => (result.status === "rejected" ? [result.reason] : []));
    if (failures.length)
      throw new AggregateError(failures, "A solo game failed on the live page or in the exported file.");
  } finally {
    child.kill();
    await exited;
  }
}
