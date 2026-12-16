import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";

const kind = process.argv[2];
assert(["real-time", "private", "cooperation"].includes(kind));
const server = spawn("npm", ["run", "--silent", "start"], {
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
  env: { ...process.env, PORT: "0" },
});
server.stderr.on("data", (data) => process.stderr.write(data));
// npm and the game live in their own process group. A timeout must reach both.
let stopped = false;
function stopServer() {
  if (stopped || !server.pid) return;
  stopped = true;
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
process.once("exit", stopServer);
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    stopServer();
    process.exitCode = 1;
    void browser?.close();
  });
}

const reader = createInterface({ input: server.stdout });
const abort = AbortSignal.timeout(15000);
const errors = [];
let browser;

try {
  const [ready] = await once(reader, "line", { signal: abort });
  const { port } = JSON.parse(ready);
  assert(Number.isInteger(port) && port > 0 && port < 65536);
  const url = "http://127.0.0.1:" + port + "/";
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const player = async (width, height, hasTouch) => {
    const p = await browser.newPage({ viewport: { width, height }, hasTouch, serviceWorkers: "block" });
    p.setDefaultTimeout(4000);
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await p.goto(url);
    assert.equal(p.url(), url);
    await p.getByTestId("slot").waitFor();
    assert(
      await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      "horizontal overflow",
    );
    return p;
  };
  const a = await player(1280, 800, false);
  await expectText(a, "phase", "waiting");
  await expectText(a, "slot", "0");

  await scores([a], 0, 0);
  await expectText(a, "winner", "-");
  if (kind === "real-time") {
    const board = a.getByTestId("board");
    if (await board.isVisible()) await board.click();
  } else {
    const button = a.getByTestId(kind === "cooperation" ? "water" : "pearl");
    if ((await button.isVisible()) && (await button.isEnabled())) await button.click();
  }
  await a.waitForTimeout(750);
  await scores([a], 0, 0);
  const b = await player(390, 844, true);
  await expectText(b, "slot", "1");
  await expectPair([a, b], "phase", "playing");
  const pair = [a, b];
  await scores(pair, 0, 0);
  await expectPair(pair, "winner", "-");
  for (const p of pair) await p.locator("canvas").first().waitFor();
  if (kind === "private") await signals(a, b);
  if (kind === "cooperation") await garden(a, b);
  if (kind === "real-time") await race(a, b);

  await expectPair(pair, "phase", "won");
  await a.waitForTimeout(300);
  await expectPair(pair, "phase", "won");
  if (kind === "cooperation") await scores(pair, 4, 4);
  else await scores(pair, 2, 1);

  await b.close();
  await expectText(a, "phase", "waiting");
  await scores([a], 0, 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, kind }));
} catch (error) {
  console.error(JSON.stringify({ ok: false, kind, errors, reason: error.message }));
  process.exitCode = 1;
} finally {
  stopServer();
  reader.close();
  if (browser) await browser.close();
}
function expectText(p, id, value) {
  return p
    .getByTestId(id)
    .filter({ hasText: new RegExp("^\\s*" + value + "\\s*$") })
    .waitFor();
}
function expectPair(pair, id, value) {
  return Promise.all(pair.map((p) => expectText(p, id, value)));
}
function scores(pair, x, y) {
  return Promise.all([expectPair(pair, "score0", String(x)), expectPair(pair, "score1", String(y))]);
}

async function signals(a, b) {
  const pair = [a, b];
  let i = 0;
  for (const [x, y, s0, s1] of [
    ["pearl", "pearl", 1, 0],
    ["azure", "amber", 1, 1],
    ["amber", "amber", 2, 1],
  ]) {
    await expectPair(pair, "round", String(++i));

    await a.getByTestId(x).click();
    await expectText(a, "mine", x);
    await expectText(b, "mine", "-");
    if (i === 1) {
      await b.waitForTimeout(250);
      const alternative = a.getByTestId("azure");
      if ((await alternative.isVisible()) && (await alternative.isEnabled())) await alternative.click();
      await a.waitForTimeout(200);
      await expectText(a, "mine", x);
    }
    await b.getByTestId(y).tap();
    await scores(pair, s0, s1);
    await expectPair(pair, "last", x + "," + y);
  }
  await expectPair(pair, "winner", "0");
}

async function garden(a, b) {
  const pair = [a, b];
  for (const [p, action] of [
    [b, "water"],
    [a, "shine"],
  ]) {
    const button = p.getByTestId(action);
    if ((await button.isVisible()) && (await button.isEnabled())) await button.click();
  }
  await a.waitForTimeout(250);
  await scores(pair, 0, 0);
  let i = 0;
  for (const [p, action] of [
    [a, "water"],
    [b, "shine"],
    [b, "water"],
    [a, "shine"],
  ]) {
    if (p === b) await p.getByTestId(action).tap();
    else await p.getByTestId(action).click();
    i++;
    await scores(pair, i, i);
  }
  await expectPair(pair, "winner", "both");
}

async function race(a, b) {
  const pair = [a, b];
  await expectPair(pair, "pos0", "0,2");
  await expectPair(pair, "pos1", "8,2");
  async function move(p, x, y) {
    const board = p.getByTestId("board");
    const bounds = await board.boundingBox();
    assert(bounds);
    const position = { x: ((x + 0.5) * bounds.width) / 9, y: ((y + 0.5) * bounds.height) / 5 };
    if (p === b) await board.tap({ position });
    else await board.click({ position });
  }
  await a.evaluate(() => {
    window.path = [];
    const label = document.querySelector('[data-testid="pos0"]');
    new MutationObserver(() => window.path.push(label.innerText.trim())).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  await move(a, 4, 2);
  await scores(pair, 1, 0);
  const path = await a.evaluate(() => window.path);
  for (const cell of ["1,2", "2,2", "3,2", "4,2"]) assert(path.includes(cell), "missing movement " + cell);
  await move(b, 2, 0);
  await scores(pair, 1, 1);
  await expectPair(pair, "pos1", "2,0");
  await move(a, 6, 4);
  await scores(pair, 2, 1);
  await expectPair(pair, "winner", "0");
}
