import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { type Browser, type Page, chromium } from "playwright-core";
import { writeAudio } from "../examples/audio/media.ts";

/** Turn a generated Last Light project into the audio example with synthetic clips. */
export function addAudioExample(directory: string) {
  writeAudio(directory);
  for (const file of ["assets.json", "client.ts", "index.html"]) {
    copyFileSync(join("examples/audio", file), join(directory, file));
  }
}

interface Started {
  loop: boolean;
  duration: number;
  gain: number;
  out: boolean;
}

interface Sound {
  started: Started[];
  playing: { duration: number; gain: number; out: boolean }[];
  context: string | null;
}

/**
 * Record each source that starts, the gain between it and the destination, and the sources that still play.
 * The page code stays unchanged. Durations are milliseconds: the theme loop has 2000, the finale 1500.
 *
 * Chromium under Playwright runs every AudioContext at once, even headful with --autoplay-policy. So apply
 * the policy here as Chrome describes it: a context stays suspended, and resume() stays pending, until a
 * call during transient user activation from a real click or key press. Playwright's evaluate() grants
 * activation too, so only trusted input events count here. Activation lasts five seconds.
 */
function instrument() {
  let activated = Number.NEGATIVE_INFINITY;
  for (const type of ["keydown", "mousedown", "pointerdown", "pointerup", "touchend", "click"]) {
    addEventListener(
      type,
      event => {
        if (event.isTrusted) activated = performance.now();
      },
      { capture: true },
    );
  }
  class GestureContext extends AudioContext {
    #allowed = false;
    override get state() {
      const state = super.state;
      return state === "running" && !this.#allowed ? "suspended" : state;
    }
    override resume() {
      if (performance.now() - activated > 5000) return new Promise<void>(() => {});
      const resumed = super.resume();
      if (!this.#allowed) {
        this.#allowed = true;
        void resumed.then(() => this.dispatchEvent(new Event("statechange")));
      }
      return resumed;
    }
  }
  window.AudioContext = GestureContext;
  const links = new Map<AudioNode, AudioNode>();
  const contexts: BaseAudioContext[] = [];
  const records: { node: AudioBufferSourceNode; active: boolean; started: Started }[] = [];
  const connect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => unknown;
  AudioNode.prototype.connect = function (this: AudioNode, target: AudioNode, ...rest: unknown[]) {
    links.set(this, target);
    if (!contexts.includes(this.context)) contexts.push(this.context);
    return connect.call(this, target, ...rest);
  } as typeof AudioNode.prototype.connect;
  const route = (node: AudioNode) => {
    let gain = 1;
    let next = links.get(node);
    while (next instanceof GainNode) {
      gain *= next.gain.value;
      next = links.get(next);
    }
    return { gain: Math.round(gain * 100) / 100, out: next instanceof AudioDestinationNode };
  };
  const start = AudioBufferSourceNode.prototype.start;
  type Timing = Parameters<AudioBufferSourceNode["start"]>;
  AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...args: Timing) {
    const duration = Math.round((this.buffer?.duration ?? 0) * 1000);
    const record = { node: this, active: true, started: { loop: this.loop, duration, ...route(this) } };
    records.push(record);
    this.addEventListener("ended", () => {
      record.active = false;
    });
    return start.apply(this, args);
  };
  const stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.stop = function (
    this: AudioBufferSourceNode,
    ...args: Parameters<AudioBufferSourceNode["stop"]>
  ) {
    for (const record of records) if (record.node === this) record.active = false;
    return stop.apply(this, args);
  };
  (window as unknown as { sound: () => Sound }).sound = () => ({
    started: records.map(record => record.started),
    playing: records
      .filter(record => record.active && record.node.loop)
      .map(record => ({
        duration: Math.round((record.node.buffer?.duration ?? 0) * 1000),
        ...route(record.node),
      })),
    context: contexts[0]?.state ?? null,
  });
}

const sound = (page: Page) => page.evaluate(() => (window as unknown as { sound: () => Sound }).sound());

async function until(page: Page, check: (state: Sound) => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  let last: Sound | undefined;
  while (Date.now() < deadline) {
    last = await sound(page);
    if (check(last)) return last;
    await page.waitForTimeout(50);
  }
  assert.fail(`${what}: ${JSON.stringify(last)}`);
}

async function open(browser: Browser, url: string, errors: string[]) {
  // A new context for each player starts without user activation, like a fresh browser session.
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.addInitScript(instrument);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    const source = new URL(message.location().url || url).pathname;
    if (message.type() === "error" && source !== "/assets/theme") errors.push(message.text());
  });
  await page.goto(url);
  return page;
}

/** Click without a user gesture. The game still receives the command. */
const tap = (page: Page, selector: string) =>
  page.evaluate(selector => (document.querySelector(selector) as HTMLElement).click(), selector);

/**
 * Check blocked playback, a failed clip and its retry, independent volumes, mute, one track per scene and
 * cleanup. Chromium runs with the autoplay policy that requires a gesture, as on a phone.
 */
export async function checkAudio(browser: Browser, url: string) {
  const errors: string[] = [];
  const first = await open(browser, url, errors);
  const second = await open(browser, url, errors);
  const note = first.locator("#sound-note");
  try {
    await first.getByText("Player 1 · Your turn").waitFor();
    await second.getByText("Player 2 · Rival’s turn").waitFor();
    // Before a gesture the page asks for music but nothing starts.
    await note.getByText("Sound is off. Tap Sound on or any button.").waitFor();
    assert.equal(await first.locator("#sound-on").isVisible(), true);
    assert.deepEqual(await sound(first), { started: [], playing: [], context: "suspended" });
    // A scripted click is no gesture. The move still counts and the page reports blocked sound.
    await tap(first, "#one");
    await second.getByText("10 lights left").waitFor();
    await note.getByText("The browser blocked sound. Tap, click or press a key to enable it.").waitFor();
    assert.deepEqual((await sound(first)).started, []);

    // The music clip fails at the first gesture. Sound runs and the game continues without the clip.
    await first.route("**/assets/theme", route => route.fulfill({ status: 404, body: "" }));
    await first.locator("#sound-on").click();
    await note.getByText(/Cannot play audio "theme"\. The game continues without it\./).waitFor();
    await first.getByRole("button", { name: "Retry sound" }).waitFor();
    await tap(second, "#two");
    await first.getByText("8 lights left").waitFor();
    // The rival's move plays the chime at the default effect volume of 80%.
    const chime = { loop: false, duration: 250, gain: 0.8, out: true };
    await until(first, state => state.started.length === 1, "chime after the rival's move");
    assert.deepEqual((await sound(first)).started, [chime]);
    assert.deepEqual((await sound(second)).started, []);

    // The retry loads the clip again and starts the theme at the default music volume of 50%.
    await first.unroute("**/assets/theme");
    await first.getByRole("button", { name: "Retry sound" }).click();
    await note.getByText("Music: theme.").waitFor();
    assert.equal(await first.locator("#sound-on").isHidden(), true);
    let state = await until(first, state => state.playing.length === 1, "theme after retry");
    assert.deepEqual(state.playing, [{ duration: 2000, gain: 0.5, out: true }]);
    assert.equal(state.context, "running");

    // Each slider changes one channel.
    await first.locator("#music").fill("20");
    await first.locator("#effects").fill("40");
    assert.equal(await first.locator("#music-level").textContent(), "20%");
    assert.equal(await first.locator("#effects-level").textContent(), "40%");
    await first.locator("#one").click();
    state = await until(first, state => state.started.length === 3, "chime at the new volume");
    assert.deepEqual(state.started.at(-1), { ...chime, gain: 0.4 });
    assert.deepEqual(state.playing, [{ duration: 2000, gain: 0.2, out: true }]);

    // Mute silences the same theme source. Unmute restores the volume without a restart.
    await first.getByRole("button", { name: "Mute" }).click();
    assert.equal(await first.locator("#mute").getAttribute("aria-pressed"), "true");
    assert.deepEqual((await sound(first)).playing, [{ duration: 2000, gain: 0, out: true }]);
    await first.getByRole("button", { name: "Unmute" }).click();
    state = await sound(first);
    assert.deepEqual(state.playing, [{ duration: 2000, gain: 0.2, out: true }]);
    assert.equal(state.started.filter(start => start.loop).length, 1);

    // Play to the end. The finale replaces the theme, and a new match brings the theme back.
    for (let lights = 7; lights > 0; lights--) {
      const page = lights % 2 ? second : first;
      if (page === first) await first.locator("#one").click();
      else await tap(second, "#one");
      await first.getByText(lights === 2 ? "1 light left" : `${lights - 1} lights left`).waitFor();
    }
    await first.getByText("Player 1 · Your rival won.").waitFor();
    state = await until(first, state => state.playing[0]?.duration === 1500, "finale after the win");
    assert.deepEqual(state.playing, [{ duration: 1500, gain: 0.2, out: true }]);
    await first.getByRole("button", { name: "Play again" }).click();
    await first.getByText("11 lights left").waitFor();
    state = await until(first, state => state.playing[0]?.duration === 2000, "theme after a new match");
    assert.deepEqual(state.playing, [{ duration: 2000, gain: 0.2, out: true }]);
    assert.deepEqual(
      state.started.filter(start => start.loop).map(start => start.duration),
      [2000, 1500, 2000],
    );
    assert.deepEqual((await sound(second)).started, []);

    // An unload stops all sound and closes the context. The back-forward cache keeps it.
    await first.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    assert.equal((await sound(first)).playing.length, 1);
    await first.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
    state = await until(first, state => state.context === "closed", "closed context after unload");
    assert.deepEqual(state.playing, []);
    assert.equal(await note.textContent(), "Sound is off. Tap Sound on or any button.");
    assert.deepEqual(errors, []);
  } finally {
    await first.context().close();
    await second.context().close();
  }
}

/** Generate a game, add the audio example and check it through simwren dev in a fresh Chromium. */
export async function audioGame(executablePath: string | undefined) {
  const root = mkdtempSync(join(tmpdir(), "simwren audio "));
  const cwd = join(root, "audio game");
  const flags = { encoding: "utf8", timeout: 45000 } as const;
  const browser = await chromium.launch({
    executablePath,
    args: ["--autoplay-policy=user-gesture-required"],
  });
  try {
    execFileSync(process.execPath, ["dist/src/cli/bin.js", "create", cwd, "--json"], flags);
    const npm = process.env.npm_execpath;
    execFileSync(
      npm ? process.execPath : "npm",
      [
        ...(npm ? [npm] : []),
        "install",
        "--offline",
        "--no-save",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        ...["typescript", "@types/node"].map(pkg => resolve("node_modules", pkg)),
      ],
      { ...flags, cwd },
    );
    addAudioExample(cwd);
    const child = spawn(join(cwd, "node_modules/.bin/simwren"), ["dev", "--port", "0", "--json"], { cwd });
    const exited = once(child, "close");
    let stderr = "";
    child.stderr.on("data", chunk => {
      stderr += chunk;
    });
    try {
      const lines = createInterface({ input: child.stdout });
      const [line] = await Promise.race([
        once(lines, "line", { signal: AbortSignal.timeout(45000) }),
        exited.then(() => assert.fail(stderr)),
      ]);
      await checkAudio(browser, `http://127.0.0.1:${JSON.parse(line).port}/`);
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  } finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await audioGame(process.env.CHROME_PATH);
  console.log("Audio passed blocked playback, retry, volumes, mute, scene changes and cleanup.");
}
