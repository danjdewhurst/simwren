import assert from "node:assert/strict";
import { once, EventEmitter } from "node:events";
import { launchChrome } from "./chrome.ts";
import { createBurrowboundHost } from "../examples/burrowbound/serve.ts";
import { moves } from "../examples/burrowbound/bot.ts";
import { burrowboundWalk } from "./burrowbound-walk.ts";
import type { State } from "../examples/burrowbound/game.ts";
import { checkSound, checkTone, recordTones, tones } from "./tone-browser.ts";

const browser = await launchChrome();
const { server, sockets } = createBurrowboundHost();
try {
  await burrowboundWalk(browser);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  const fox = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const hare = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors: string[] = [];
  const pages = [fox, hare];
  for (const page of pages) page.on("pageerror", e => errors.push(e.message));
  type Frame = { state: State; ack: number; tick: number; connected: boolean[] };
  const frames: Frame[] = [];
  const received = new EventEmitter();
  pages.forEach((page, index) => {
    page.on("websocket", socket =>
      socket.on("framereceived", ({ payload }) => {
        frames[index] = JSON.parse(String(payload));
        received.emit("snapshot");
      }),
    );
  });
  async function waitUntil(ready: () => boolean) {
    const signal = AbortSignal.timeout(4000);
    while (!ready()) await once(received, "snapshot", { signal });
  }
  await hare.addInitScript(recordTones);
  await fox.goto(url);
  await fox.getByText(/second tab/).waitFor();

  await hare.goto(url);
  await hare.getByText(/both blue diamonds together/).waitFor();
  await fox.getByRole("button", { name: "Field guide" }).click();
  await fox.getByText("Back to game").click();
  await hare.getByText("Sound off").tap();
  await hare.getByText("Sound on").waitFor();
  const [chime] = await tones(hare);
  assert.deepEqual(chime, { from: 523, to: 523, seconds: 1.3, volume: 0.085, at: chime?.at });
  await checkTone(fox, "/src/client/audio.js");
  await checkSound(browser, url + "/src/client/audio.js");
  // A quick press must move one tile.
  await fox.keyboard.press("ArrowRight");
  await waitUntil(() => frames[0]?.ack === 1);
  const tick = frames[0]?.tick ?? 0;
  await waitUntil(() => (frames[0]?.tick ?? 0) >= tick + 2);
  assert.equal(frames[0]?.state.players[0]?.x, 3);
  const keys = {
    restart: "Space",
    up: "ArrowUp",
    down: "ArrowDown",
    right: "ArrowRight",
    left: "ArrowLeft",
    act: "Space",
  };
  for (let i = 0; i < 160; i++) {
    const current = frames[0]?.state;
    assert(current);
    if (current.outcome) break;
    const before = frames.map(f => f.ack);
    const inputs = moves(current);
    await Promise.all(
      inputs.map(async (input, index) => {
        if (!input) return;
        if (index === 0) await fox.keyboard.press(keys[input]);
        else await hare.locator('[data-action="' + input + '"]').tap();
      }),
    );
    await waitUntil(() => inputs.every((input, i) => !input || frames[i]?.ack === (before[i] ?? 0) + 1));
    const latest = Math.max(...frames.map(f => f.tick));
    await waitUntil(() => (frames[0]?.tick ?? 0) >= latest);
  }
  for (const page of pages) await page.getByText(/You escaped/).waitFor({ timeout: 2000 });
  await hare.locator('[data-action="act"]').tap();
  const endTick = frames[0]?.tick ?? 0;
  await waitUntil(() => (frames[0]?.tick ?? 0) >= endTick + 2);
  assert.equal(frames[0]?.state.outcome, "won");
  await fox.getByRole("button", { name: "New expedition" }).click();
  await hare.getByText("Floor 1/5").waitFor({ timeout: 2000 });
  await waitUntil(() => frames.every(f => f.state.seed === 2 && f.connected.every(Boolean)));
  // Sound stays on for the whole match and after a disconnect.
  assert.equal(await hare.locator("#sound").getAttribute("aria-pressed"), "true");
  assert((await tones(hare)).length > 1);
  for (const client of sockets.clients) client.close();
  await hare.getByText("Connection lost. Reload to rejoin.").waitFor();
  assert.equal(await hare.locator("#sound").textContent(), "Sound on");
  assert.equal(await hare.locator("#sound").getAttribute("aria-pressed"), "true");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
