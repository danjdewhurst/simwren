import assert from "node:assert/strict";
import { once } from "node:events";
import { launchChrome } from "./chrome.ts";
import { chatHost } from "../examples/seed-dash/chat-host.ts";

const browser = await launchChrome({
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
        let stream = await get(options);
        if (document.body.dataset.tone) {
          for (const track of stream.getTracks()) track.stop();
          const context = new AudioContext();
          const tone = new OscillatorNode(context, { frequency: 500 });
          const output = context.createMediaStreamDestination();
          tone.connect(output);
          tone.start();
          stream = output.stream;
        }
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
      const heard: number[] = [];
      Object.assign(window, { heard });
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        const samples = this.buffer?.getChannelData(0) ?? [];
        if (samples.some(value => value !== 0)) {
          document.body.dataset.heard = "yes";
          heard.push(...samples);
        }
        start.apply(this, args);
      };
      // Count the microphone processors that the audio thread still calls. Their own code stays unchanged.
      const probe = `const called = new Set();
        const register = registerProcessor;
        globalThis.registerProcessor = (name, Base) => register(name, class extends Base {
          process(...args) {
            called.add(this);
            return super.process(...args);
          }
        });
        register("probe", class extends AudioWorkletProcessor {
          constructor() {
            super();
            this.port.onmessage = () => {
              this.port.postMessage(called.size);
              called.clear();
            };
          }
          process() {
            return true;
          }
        });`;
      const { AudioContext } = window;
      const device = new AudioContext();
      const rate = device.sampleRate;
      void device.close();
      window.AudioContext = class extends AudioContext {
        // Firefox refuses a microphone in a context with another sample rate.
        createMediaStreamSource(stream: MediaStream) {
          if (this.sampleRate !== rate) throw new DOMException("Other sample rate", "NotSupportedError");
          return super.createMediaStreamSource(stream);
        }
        constructor(options?: AudioContextOptions) {
          super(options);
          const worklet = this.audioWorklet;
          const add = worklet.addModule.bind(worklet);
          worklet.addModule = async url => {
            await add(URL.createObjectURL(new Blob([probe], { type: "text/javascript" })));
            await add(url);
            const node = new AudioWorkletNode(this, "probe");
            node.connect(this.destination);
            const count = () =>
              new Promise<number>(resolve => {
                node.port.onmessage = event => resolve(event.data);
                node.port.postMessage(null);
              });
            Object.assign(window, {
              async capturing() {
                await count();
                await new Promise(resolve => setTimeout(resolve, 200));
                return count();
              },
            });
          };
        }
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
  const capturing = () => a.evaluate(() => (Reflect.get(window, "capturing") as () => Promise<number>)());
  await a.locator("#talk").hover();
  await a.mouse.down();
  await a.getByText("Mic live").waitFor();
  await b.locator("body[data-heard=yes]").waitFor();
  assert.equal(await capturing(), 1);
  await a.mouse.up();
  const ended = () => a.waitForFunction(() => Reflect.get(window, "track").readyState === "ended");
  await ended();
  // The worklet converts the rate of the device to 16 kHz, so the pitch must stay.
  await a.evaluate(() => {
    document.body.dataset.tone = "yes";
  });
  await b.evaluate(() => Reflect.get(window, "heard").splice(0));
  await a.mouse.down();
  await a.getByText("Mic live").waitFor();
  await b.waitForFunction(() => Reflect.get(window, "heard").length > 16000);
  await a.mouse.up();
  await ended();
  const pitch = await b.evaluate(() => {
    // Skip the start, which can still hold the end of the last recording.
    const samples: number[] = Reflect.get(window, "heard").slice(3200);
    const rises = samples.filter((value, i) => value >= 0 && (samples[i - 1] ?? 0) < 0).length;
    return (rises * 16000) / samples.length;
  });
  assert(Math.abs(pitch - 500) < 15, `A 500 Hz tone arrived at ${pitch} Hz`);
  await a.evaluate(() => {
    delete document.body.dataset.tone;
  });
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
  // Each press adds a processor to the audio thread. A release must also end it. A busy audio thread can need more
  // than one check, but a processor that leaks runs for as long as the page.
  let left = await capturing();
  for (let check = 0; left && check < 20; check++) left = await capturing();
  assert.equal(left, 0, "A finished press must leave no microphone processor");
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
