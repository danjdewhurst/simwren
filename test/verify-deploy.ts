import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import decodeQR from "qr/decode.js";
import type { Field } from "../examples/seed-dash/game.ts";
import { peer } from "./room-peer.ts";

async function play(url: string, invite: string) {
  const a = peer<Field>(url, { type: "join", invite });
  await a.until(f => f.phase === "waiting");
  const b = peer<Field>(url, { type: "join", invite });
  await a.until(f => f.phase === "playing");
  a.send(a.frame.state.seed);
  await b.until(f => f.state.birds[0]?.score === 1);
  b.send(b.frame.state.seed);
  await a.until(f => f.state.birds[1]?.score === 1);
  a.socket.terminate();
  await b.until(f => f.phase === "paused");
  const back = peer<Field>(url, { type: "resume", token: a.seat.token });
  await back.until(f => f.phase === "playing");
  b.socket.terminate();
  await back.until(f => f.phase === "paused");
  const other = peer<Field>(url, { type: "resume", token: b.seat.token });
  await other.until(f => f.phase === "playing");
  assert.deepEqual(
    other.frame.state.birds.map(bird => bird.score),
    [1, 1],
  );
  assert.equal(await back.closed, 4012);
  assert.equal(await other.closed, 4012);
}

async function browsers(file: string, link: string) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    const card = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await card.goto(pathToFileURL(file).href);
    const code = await card.locator("strong").innerText();
    const pixels = await card.evaluate(async () => {
      const svg = document.querySelector("svg");
      if (!svg) throw new Error("Missing QR code.");
      const image = new Image();
      image.src = "data:image/svg+xml," + encodeURIComponent(svg.outerHTML);
      await image.decode();
      const canvas = document.createElement("canvas");
      const size = svg.viewBox.baseVal.width * 6;
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Missing canvas context.");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(image, 0, 0, size, size);
      return { size, data: Array.from(ctx.getImageData(0, 0, size, size).data) };
    });
    assert.equal(
      decodeQR({ width: pixels.size, height: pixels.size, data: Uint8Array.from(pixels.data) }),
      link,
    );
    assert(await card.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const a = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const b = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    for (const page of [a, b]) {
      page.setDefaultTimeout(6000);
      await page.goto(link);
      await page.locator("#invite").fill(code);
      await page.getByRole("button", { name: "Join room" }).click();
      if (page === a) await page.getByText("Waiting for players").waitFor();
    }
    await a.getByText(/Two players/).waitFor();
    await a.locator("canvas").click();
    await b.locator("#coral").filter({ hasText: "· 1" }).waitFor();
    // Seed Dash advances the seed from tile 58 to tile 105.
    const box = await b.locator("canvas").boundingBox();
    assert(box);
    await b.touchscreen.tap(box.x + (box.width * 1.5) / 13, box.y + (box.height * 8.5) / 9);
    await a.locator("#sky").filter({ hasText: "· 1" }).waitFor();
    await a.reload();
    await a.getByText(/Two players/).waitFor();
    await b.reload();
    for (const page of [a, b]) {
      await page.getByText("The playtest has ended. Check the verification report.").waitFor();
    }
  } finally {
    await browser.close();
  }
}

export async function verifyDeployment(root: string, dash: { container: string; url: string; port: number }) {
  const file = join(root, "private invitation.html");
  const child = spawn(
    process.execPath,
    ["examples/cli.ts", "verify", dash.container, "--invite-file", file, "--timeout", "40", "--json"],
    { timeout: 60000 },
  );
  const exit = once(child, "close");
  let stdout = "",
    stderr = "";
  child.stdout.on("data", chunk => {
    stdout += chunk;
  });
  child.stderr.on("data", chunk => {
    stderr += chunk;
  });
  try {
    while (!stderr.includes("Private invitation")) {
      const event = await Promise.race([once(child.stderr, "data"), exit.then(() => assert.fail(stdout))]);
      assert(event);
    }
    const html = await readFile(file, "utf8");
    const code = html.match(/<strong>([A-Z2-9 ]+)<\/strong>/)?.[1];
    assert(code);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    if (process.env.CHROME_PATH) await browsers(file, "http://127.0.0.1:" + dash.port + "/");
    else await play(dash.url, code.replaceAll(" ", ""));
    assert.equal((await exit)[0], 0, stdout);
    for (const value of [code, code.replaceAll(" ", "")]) assert(!(stdout + stderr).includes(value));
    const player = { joined: true, moved: true, scored: true, resumed: true, connected: true };
    assert.deepEqual(JSON.parse(stdout), {
      ok: true,
      route: "local",
      checks: { host: true, network: true, players: [player, player] },
    });
  } finally {
    if (child.exitCode === null) child.kill();
    await exit;
  }
}
