import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { chatHost } from "../examples/seed-dash/chat-host.ts";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
const { server, sockets } = chatHost();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  const errors: string[] = [];
  async function open(allow: boolean) {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 1100 },
    });
    page.setDefaultTimeout(6000);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(allowed => {
      const media = navigator.mediaDevices;

      const get = media.getUserMedia.bind(media);
      media.getUserMedia = async options => {
        document.body.dataset.request = "yes";
        if (!allowed) throw new DOMException("Denied", "NotAllowedError");
        const stream = await get(options);
        const track = stream.getTracks()[0];
        if (track) Object.defineProperty(window, "track", { configurable: true, value: track });
        if (document.body.dataset.defer) {
          await new Promise<void>(resolve => {
            window.addEventListener("grant", () => resolve(), { once: true });
            document.body.dataset.pending = "yes";
          });
        }
        return stream;
      };
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer?.getChannelData(0).some(value => value !== 0)) document.body.dataset.heard = "yes";
        start.apply(this, args);
      };
    }, allow);
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector("#status")?.textContent !== "Connecting…");
    assert.equal(await page.getAttribute("body", "data-request"), null);
    return page;
  }
  const a = await open(true);
  if (process.env.CHAT_SCREENSHOT) await a.screenshot({ path: process.env.CHAT_SCREENSHOT });
  const b = await open(false);
  await b.locator("#listen").click();
  await b.locator("#talk").focus();
  await b.keyboard.down("Space");
  await b.getByText("Mic unavailable. Use text.").waitFor();
  await b.keyboard.up("Space");
  await b.getByRole("textbox").fill("test <b>message</b>");
  await b.getByText("Send", { exact: true }).click();
  await a.getByText("test <b>message</b>").waitFor();
  await b.locator("#channel").selectOption("nearby");
  async function say(message: string) {
    await b.getByRole("textbox").fill(message);
    await b.getByRole("textbox").press("Enter");
  }
  await say("too far");
  await b.locator("#channel").selectOption("team");
  await say("same team");
  await a.getByText("same team").waitFor();
  assert.equal(await a.getByText("too far").count(), 0);
  await a.locator("#block").check();
  // A later game command and acknowledgement form a barrier on this socket.
  await a.locator("canvas").click();
  await a.locator("#network").filter({ hasText: "Delay" }).waitFor();
  await say("blocked");
  await b.locator("canvas").click();
  await b.locator("#network").filter({ hasText: "Delay" }).waitFor();
  assert.equal(await a.getByText("blocked").count(), 0);
  await a.locator("#block").uncheck();
  await a.locator("#talk").hover();
  await a.mouse.down();
  await a.getByText("Mic live").waitFor();
  await b.locator("body[data-heard=yes]").waitFor();
  await a.mouse.up();
  const ended = () => a.waitForFunction(() => Reflect.get(window, "track").readyState === "ended");
  await ended();
  await a.evaluate(() => {
    document.body.dataset.defer = "yes";
  });
  await a.locator("#talk").focus();
  await a.keyboard.press("Meta+Space");
  assert.equal(await a.getAttribute("body", "data-pending"), null);
  await a.keyboard.down("Space");
  await a.locator("body[data-pending=yes]").waitFor();
  await a.keyboard.up("Space");
  await a.evaluate(() => {
    delete document.body.dataset.defer;
    window.dispatchEvent(new Event("grant"));
  });
  await ended();
  await a.keyboard.down("Space");
  await a.getByText("Mic live").waitFor();
  await a.keyboard.down("Meta");
  await ended();
  await a.keyboard.up("Meta");
  await a.keyboard.up("Space");
  await a.keyboard.down("Space");
  await a.getByText("Mic live").waitFor();
  for (const socket of sockets.clients) socket.terminate();
  await ended();
  await a.locator("#chat").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Chat passed with fake Chromium media");
} finally {
  await browser.close();
  sockets.close();
  server.close();
}
