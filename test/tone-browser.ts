import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";

interface Tone {
  from: number;
  to: number;
  seconds: number;
  volume: number;
  /** Start time on the clock of the context. */
  at: number;
}

declare global {
  interface Window {
    tones: Tone[];
    soundCheck: {
      contexts: AudioContext[];
      changes: boolean[];
      problems: string[];
      sound: ReturnType<typeof import("../src/client/audio.ts").bindSound>;
    };
  }
}

/** Pass this to `addInitScript`. It records the pitch, length and peak of each tone that a page plays. */
export function recordTones() {
  window.tones = [];
  const round = (value: number) => Math.round(value * 10000) / 10000;
  const pitches = new Map<AudioParam, { from: number; to: number }>();
  const peaks = new Map<AudioParam, number>();
  const envelopes = new Map<AudioNode, AudioNode>();
  const { setValueAtTime, linearRampToValueAtTime, exponentialRampToValueAtTime } = AudioParam.prototype;
  AudioParam.prototype.setValueAtTime = function (value, time) {
    pitches.set(this, { from: value, to: value });
    return setValueAtTime.call(this, value, time);
  };
  AudioParam.prototype.linearRampToValueAtTime = function (value, time) {
    peaks.set(this, value);
    return linearRampToValueAtTime.call(this, value, time);
  };
  AudioParam.prototype.exponentialRampToValueAtTime = function (value, time) {
    const pitch = pitches.get(this);
    if (pitch) pitch.to = value;
    return exponentialRampToValueAtTime.call(this, value, time);
  };
  const connect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => unknown;
  AudioNode.prototype.connect = function (this: AudioNode, target: AudioNode, ...rest: unknown[]) {
    envelopes.set(this, target);
    return connect.call(this, target, ...rest);
  } as typeof AudioNode.prototype.connect;
  const starts = new Map<AudioNode, number>();
  const { start, stop } = OscillatorNode.prototype;
  OscillatorNode.prototype.start = function (when = 0) {
    starts.set(this, when);
    start.call(this, when);
  };
  OscillatorNode.prototype.stop = function (when = 0) {
    const pitch = pitches.get(this.frequency);
    const envelope = envelopes.get(this);
    const at = starts.get(this) ?? 0;
    if (pitch && envelope instanceof GainNode) {
      window.tones.push({
        ...pitch,
        seconds: round(when - at),
        volume: peaks.get(envelope.gain) ?? 0,
        at,
      });
    }
    stop.call(this, when);
  };
}

export const tones = (page: Page) => page.evaluate(() => window.tones);

/** Render a tone from the served module and check that it is audible, has the right pitch and ends. */
export async function checkTone(page: Page, module: string) {
  const result = await page.evaluate(async module => {
    const { tone } = (await import(module)) as typeof import("../src/client/audio.ts");
    const rate = 48000;
    async function render(running: boolean) {
      const context = new OfflineAudioContext(1, rate, rate);
      const state = context.state;
      // An offline context is suspended until rendering starts, and tone() then adds nothing. Report
      // "running" here, so the real nodes can be scheduled before the render.
      if (running) Object.defineProperty(context, "state", { value: "running" });
      tone(context.destination, { from: 440, seconds: 0.5, volume: 0.5, at: 0.25 });
      const samples = (await context.startRendering()).getChannelData(0);
      const peak = (from: number, to: number) =>
        samples.subarray(from * rate, to * rate).reduce((most, value) => Math.max(most, Math.abs(value)), 0);
      let rises = 0;
      for (let i = 0.3 * rate; i < 0.4 * rate; i++) {
        if ((samples[i - 1] ?? 0) < 0 && (samples[i] ?? 0) >= 0) rises++;
      }
      return {
        state,
        before: peak(0, 0.25),
        peak: peak(0.25, 0.75),
        after: peak(0.76, 1),
        hertz: rises * 10,
      };
    }
    // Check the real state gate and the ended event with a live context as well.
    const live = new AudioContext();
    await live.suspend();
    let created = 0;
    let released = 0;
    const createOscillator = live.createOscillator.bind(live);
    let ended: Promise<unknown> | undefined;
    live.createOscillator = () => {
      created++;
      const node = createOscillator();
      const disconnect = node.disconnect.bind(node) as () => void;
      node.disconnect = () => {
        released++;
        disconnect();
      };
      ended = new Promise(resolve => node.addEventListener("ended", () => setTimeout(resolve)));
      return node;
    };
    tone(live.destination, { from: 440, seconds: 0.05 });
    const locked = created;
    await live.resume();
    tone(live.destination, { from: 440, seconds: 0.05 });
    await ended;
    await live.close();
    return { gated: await render(false), sound: await render(true), locked, created, released };
  }, module);
  assert.equal(result.gated.state, "suspended");
  assert.equal(result.gated.peak, 0);
  const { before, peak, after, hertz } = result.sound;
  assert.equal(before, 0);
  assert(peak > 0.4 && peak <= 0.5, `peak ${peak}`);
  assert.equal(after, 0);
  assert(Math.abs(hertz - 440) <= 10, `${hertz} Hz`);
  assert.deepEqual([result.locked, result.created, result.released], [0, 1, 1]);
}

/** Use a sound button from the served module at `url` with real clicks, contexts and a real refusal. */
export async function checkSound(browser: Browser, url: string) {
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);
  try {
    const blank = new URL("/sound-check", url).href;
    await page.route(blank, route => route.fulfill({ contentType: "text/html", body: "<button>Sound" }));
    await page.addInitScript(url => {
      const check = { contexts: [] as AudioContext[], changes: [] as boolean[], problems: [] as string[] };
      const Real = AudioContext;
      window.AudioContext = class extends Real {
        constructor() {
          super();
          check.contexts.push(this);
        }
      };
      addEventListener("load", async () => {
        const { bindSound } = (await import(url)) as typeof import("../src/client/audio.ts");
        const button = document.querySelector("button");
        if (!button) throw new Error("Missing button");
        const sound = bindSound(button, {
          onchange: output => check.changes.push(output !== null),
          onproblem(problem) {
            check.problems.push(problem.code);
            console.log(problem.code);
          },
        });
        window.soundCheck = { ...check, sound };
        button.click();
      });
    }, url);
    // The page clicks the button at load. That is no user action, so Chromium keeps the start pending until
    // the time limit. Wait for the console, because evaluate() counts as a user action.
    const refused = page.waitForEvent("console", message => message.text() === "blocked");
    await page.goto(blank);
    await refused;
    const button = page.locator("button");
    const read = () =>
      page.evaluate(() => {
        const { contexts, changes, problems, sound } = window.soundCheck;
        const pressed = document.querySelector("button")?.getAttribute("aria-pressed");
        return { on: sound.output !== null, pressed, states: contexts.map(c => c.state), changes, problems };
      });
    /** Wait until sound is on or off and every context but a running one is closed. */
    const until = (on: boolean) =>
      page.waitForFunction(on => {
        const { contexts, sound } = window.soundCheck;
        const open = contexts.filter(context => context.state !== "closed");
        return (sound.output !== null) === on && open.length === Number(on);
      }, on);

    await until(false);
    assert.deepEqual(await read(), {
      on: false,
      pressed: "false",
      states: ["closed"],
      changes: [],
      problems: ["blocked"],
    });

    await button.click();
    await until(true);
    await page.evaluate(() => {
      const { sound } = window.soundCheck;
      if (!sound.output) throw new Error("Sound is off");
      const analyser = sound.output.context.createAnalyser();
      sound.output.connect(analyser);
      sound.tone({ from: 440, seconds: 10, volume: 0.5 });
      Object.assign(window, { analyser });
    });
    await page.waitForFunction(() => {
      const { analyser } = window as unknown as { analyser: AnalyserNode };
      const samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(samples);
      return Math.max(...samples) > 0.2;
    });
    await button.click();
    await until(false);

    // Hold the first resume. The second click starts sound, and the late first resume changes nothing.
    await page.evaluate(() => {
      const { resume } = AudioContext.prototype;
      AudioContext.prototype.resume = () => {
        AudioContext.prototype.resume = resume;
        return new Promise(resolve => addEventListener("finish-resume", () => resolve(), { once: true }));
      };
      const button = document.querySelector("button");
      button?.click();
      button?.click();
    });
    await until(true);
    await page.evaluate(() => window.dispatchEvent(new Event("finish-resume")));
    await until(true);
    // The browser stops the context, as a phone does for a call. The helper starts it again.
    const stopped = await page.evaluate(async () => {
      const { output } = window.soundCheck.sound;
      const context = output?.context as AudioContext;
      Object.assign(window, { output });
      await context.suspend();
      return context.state;
    });
    assert.equal(stopped, "suspended");
    await page.waitForFunction(() => {
      const { output } = window as unknown as { output: AudioNode };
      return output.context.state === "running" && window.soundCheck.sound.output === output;
    });
    await until(true);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await until(false);

    // Chromium starts a context during a real click, so suspend it before the refusal.
    await page.evaluate(() => {
      const { resume } = AudioContext.prototype;
      AudioContext.prototype.resume = async function () {
        AudioContext.prototype.resume = resume;
        await this.suspend();
        throw new DOMException("No", "NotAllowedError");
      };
    });
    await button.click();
    await page.waitForFunction(() => window.soundCheck.problems.length === 2);
    await until(false);

    await button.click();
    await until(true);
    await page.evaluate(() => window.soundCheck.sound.unbind());
    await until(false);
    await button.click();
    assert.deepEqual(await read(), {
      on: false,
      pressed: "false",
      states: Array(6).fill("closed"),
      changes: [true, false, true, false, true, false],
      problems: ["blocked", "blocked"],
    });
  } finally {
    await page.close();
  }
}
