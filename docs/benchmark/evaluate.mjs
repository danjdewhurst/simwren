import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

import { scenario, probe } from "./effort/scenarios.mjs";

const kind = process.argv[2];
const soloControls = {
  tram: "right",
  seal: "oak",
  kiln: "large",
  orbit: "forward",
  chord: "low",
  lift: "two",
};
const effort = Object.hasOwn(soloControls, kind);
assert(effort || ["real-time", "private", "cooperation"].includes(kind));
const server = spawn("npm", ["run", "--silent", "start"], {
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
  env: { ...process.env, PORT: "0" },
});
server.stderr.on("data", (data) => process.stderr.write(data));
// npm and the game live in their own process group. A timeout must reach both.
let stopping;
function signalGroup(signal) {
  if (!server.pid) return false;
  try {
    return process.kill(-server.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}
function killServer() {
  signalGroup("SIGKILL");
}
async function shutdown() {
  if (signalGroup("SIGTERM")) {
    // npm can exit first. Check the entire group before the outer timeout expires.
    for (let i = 0; i < 10 && signalGroup(0); i++) await delay(50);
    if (signalGroup(0)) killServer();
  }
  process.off("exit", killServer);
}
function stopServer() {
  return stopping ??= shutdown();
}
process.once("exit", killServer);
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    process.exitCode = 1;
    void stopServer();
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
  if (process.argv[3] === "--probe") {
    assert(effort);
    await probe(kind, port);
  } else await play(port);
  console.log(JSON.stringify({ ok: true, kind }));
} catch (error) {
  console.error(JSON.stringify({ ok: false, kind, errors, reason: error.message }));
  process.exitCode = 1;
} finally {
  await stopServer();
  reader.close();
  if (browser) await browser.close();
}

async function play(port) {
  const url = "http://127.0.0.1:" + port + "/";
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const player = async (width, height, hasTouch) => {
    const p = await browser.newPage({ viewport: { width, height }, hasTouch, serviceWorkers: "block" });
    p.setDefaultTimeout(4000);
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    const context = p.context();
    await context.routeWebSocket("**/*", route => {
      if (new URL(route.url()).origin === "ws://127.0.0.1:" + port) {
        route.connectToServer();
        return;
      }
      errors.push("Off-origin socket");
      return route.close();
    });
    // Chromium checks each hop, including a redirect from a local URL.
    const session = await context.newCDPSession(p);
    session.on("Fetch.requestPaused", async ({ requestId, request }) => {
      try {
        if (new URL(request.url).origin === new URL(url).origin) {
          await session.send("Fetch.continueRequest", { requestId });
        } else {
          errors.push("Off-origin request");
          await session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
        }
      } catch {
        if (!p.isClosed()) errors.push("Request interception failed");
      }
    });
    await session.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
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
  const originalControl = kind === "real-time" ? "board" : kind === "cooperation" ? "water" : "pearl";
  const solo = a.getByTestId(effort ? soloControls[kind] : originalControl);
  if (await solo.isVisible() && await solo.isEnabled()) {
    // A waiting overlay may receive the click. The separate socket probe checks server enforcement.
    await solo.scrollIntoViewIfNeeded();
    const box = await solo.boundingBox();
    if (box) await a.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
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
  if (effort) await scenario(kind, a, b, scores, expectText, expectPair);
  if (kind === "private") await signals(a, b);
  if (kind === "cooperation") await garden(a, b);
  if (kind === "real-time") await race(a, b);

  await expectPair(pair, "phase", "won");
  await a.waitForTimeout(300);
  await expectPair(pair, "phase", "won");
  if (kind === "kiln") await scores(pair, 7, 7);
  else if (kind === "lift") await scores(pair, 6, 6);
  else if (kind === "cooperation") await scores(pair, 4, 4);
  else await scores(pair, 2, 1);

  await b.close();
  await expectText(a, "phase", "waiting");
  await scores([a], 0, 0);
  assert.deepEqual(errors, []);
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
    new MutationObserver(() => {
      const label = document.querySelector('[data-testid="pos0"]');
      if (label) window.path.push(label.innerText.trim());
    }).observe(document.body, {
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
