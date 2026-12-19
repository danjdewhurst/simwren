import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Browser, WebSocket } from "playwright-core";
import { launchChrome } from "./chrome.ts";
import { installStarter, starterHost } from "./last-light.ts";

async function player(browser: Browser, url: string, number: number) {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(`Player ${number}: ${error.name} in starter client`));
  const [socket] = await Promise.all([page.waitForEvent("websocket"), page.goto(url)]);
  await page.getByText(`Player ${number} ·`, { exact: false }).waitFor();
  return { page, socket, errors };
}

async function afterMove(socket: WebSocket, slot: number) {
  const { payload } = await socket.waitForEvent("framereceived", {
    timeout: 10000,
    predicate: frame => JSON.parse(frame.payload.toString()).state.step === 1,
  });
  const { state, connected, slot: actual } = JSON.parse(payload.toString());
  assert.equal(actual, slot, "Snapshot went to the wrong player");
  assert.deepEqual(connected, [true, true]);
  assert.equal(state.lights, 9, "Take 2 must remove two lights");
  assert.equal(state.turn, 1, "Player 2 must have the next turn");
  assert.equal(state.winner, null);
  return state;
}

async function play(browser: Browser, url: string) {
  const a = await player(browser, url, 1);
  const b = await player(browser, url, 2);
  await a.page.getByText("Player 1 · Your turn").waitFor();
  await b.page.getByText("Player 2 · Rival’s turn").waitFor();
  for (const page of [a.page, b.page]) await page.getByText("11 lights left", { exact: true }).waitFor();
  console.log("Both players joined. Waiting for Take 2 and step 1 on both sockets.");
  const [first, second, sent] = await Promise.all([
    afterMove(a.socket, 0),
    afterMove(b.socket, 1),
    a.socket.waitForEvent("framesent", { timeout: 10000 }),
    a.page.getByRole("button", { name: "Take 2" }).click(),
  ]);
  const move = JSON.parse(sent.payload.toString());
  assert(move.take === 2 && move.step === 0, "Expected Take 2 on the opening turn");
  // Never print the match identifier or raw frames.
  assert(isDeepStrictEqual(first, second), "Players received different states at step 1");
  for (const page of [a.page, b.page]) await page.getByText("9 lights left", { exact: true }).waitFor();
  await a.page.locator("#two:disabled").waitFor();
  await b.page.locator("#two:enabled").waitFor();
  assert.deepEqual([...a.errors, ...b.errors], []);
}

const started = performance.now();
const root = mkdtempSync(join(tmpdir(), "simwren-smoke-"));
const cwd = join(root, "game");
try {
  console.log("Create and compile the minimal Last Light starter.");
  installStarter(cwd, "minimal");
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc"], {
    cwd,
    timeout: 30000,
    stdio: "inherit",
  });
  const browser = await launchChrome({ timeout: 20000 });
  try {
    const {
      host: { server, sockets },
    } = await starterHost(cwd);
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening", { signal: AbortSignal.timeout(5000) });
      const address = server.address();
      assert(address && typeof address === "object");
      console.log(`Chrome ${browser.version()}: connect two players on separate pages.`);
      await play(browser, `http://127.0.0.1:${address.port}/`);
      console.log(`Last Light smoke passed in ${Math.round(performance.now() - started)} ms.`);
    } finally {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
