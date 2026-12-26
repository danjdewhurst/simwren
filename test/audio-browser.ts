import { fakeGamepad, gamepad } from "./input-browser.ts";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Browser, Page } from "playwright-core";
import { launchChrome } from "./chrome.ts";
import { loop, writeAudio } from "../examples/audio/media.ts";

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
  /** Effects that still sound. */
  effects: number;
  /** Calls to resume() on any context. */
  resumes: number;
  context: string | null;
}

/** `gesture` applies the autoplay policy, `allowed` lets sound start at once and `none` has no Web Audio. */
type Policy = "gesture" | "allowed" | "none";

/**
 * Record each source that starts, the gain between it and the destination, and the sources that still play.
 * The page code stays unchanged. Durations are milliseconds: the theme loop has 2000, the finale 1500.
 *
 * Chromium under Playwright runs every AudioContext at once, even headful with --autoplay-policy. So apply
 * the policy here as Chrome describes it: a context stays suspended, and resume() stays pending, until a
 * call during transient user activation from a real click or key press. Playwright's evaluate() grants
 * activation too, so only trusted input events count here. Activation lasts five seconds.
 */
function instrument(policy: Policy) {
  if (policy === "none") {
    window.AudioContext = class {
      constructor() {
        throw new Error("No audio device");
      }
    } as unknown as typeof AudioContext;
    return;
  }
  let activated = Number.NEGATIVE_INFINITY;
  let resumes = 0;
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
    #allowed = policy === "allowed";
    override get state() {
      const state = super.state;
      return state === "running" && !this.#allowed ? "suspended" : state;
    }
    override resume() {
      resumes++;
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
  // The current value of each connected gain node, so a check can wait for a ramp to settle.
  (window as unknown as { gains: () => number[] }).gains = () =>
    [...links.keys()]
      .filter(node => node instanceof GainNode)
      .map(node => Math.round((node as GainNode).gain.value * 100) / 100);
  (window as unknown as { sound: () => Sound }).sound = () => ({
    started: records.map(record => record.started),
    playing: records
      .filter(record => record.active && record.node.loop)
      .map(record => ({
        duration: Math.round((record.node.buffer?.duration ?? 0) * 1000),
        ...route(record.node),
      })),
    effects: records.filter(record => record.active && !record.node.loop).length,
    resumes,
    context: contexts.at(-1)?.state ?? null,
  });
  // Close the page's context like the browser or another script would.
  (window as unknown as { closeAudio: () => Promise<void> }).closeAudio = () =>
    (contexts.at(-1) as AudioContext).close();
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

// A three-second chime, so the checks can see effects that still sound.
const longChime = loop([880, 988], 1.5);

async function open(browser: Browser, url: string, errors: string[], policy: Policy = "gesture") {
  // A new context for each player starts without user activation, like a fresh browser session.
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.route("**/assets/chime", route =>
    route.fulfill({ body: longChime, contentType: "audio/wav" }),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.addInitScript(instrument, policy);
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

const focused = (page: Page) => page.evaluate(() => document.activeElement?.id ?? null);
const saved = (page: Page) =>
  page.evaluate(
    () => JSON.parse(localStorage.getItem("simwren:preferences:last-light:0") ?? "null")?.value.sound,
  );
const off = "Sound is off. Select Sound on to play music and effects.";

/**
 * A browser that allows sound at once still plays nothing until the player chooses it. A keyboard user
 * turns sound on and keeps focus. The saved choice starts the music at the next visit. Without Web Audio
 * the sound controls are disabled.
 */
async function checkChoice(browser: Browser, url: string, errors: string[]) {
  const page = await open(browser, url, errors, "allowed");
  try {
    await page.getByText("Player 1 · Open a second tab to play.").waitFor();
    await page.locator("#sound-note").getByText(off).waitFor();
    // Give an eager page time to start music. Nothing may start.
    await page.waitForTimeout(500);
    assert.deepEqual(await sound(page), {
      started: [],
      playing: [],
      effects: 0,
      resumes: 0,
      context: "running",
    });
    // The move buttons are disabled, so the first Tab reaches Sound on.
    await page.keyboard.press("Tab");
    assert.equal(await focused(page), "sound-on");
    await page.keyboard.press("Enter");
    await page.locator("#sound-note").getByText("Music: theme.").waitFor();
    assert.equal(await page.locator("#sound-on").isHidden(), true);
    assert.equal(await focused(page), "mute");
    await until(page, state => state.playing.length === 1, "theme after Sound on");
    assert.deepEqual(await saved(page), { on: true, muted: false, music: 0.5, effects: 0.8 });
    // The saved choice starts the theme after a reload without input.
    await page.reload();
    await page.getByText("Player 1 · Open a second tab to play.").waitFor();
    const state = await until(page, state => state.playing.length === 1, "theme from the saved choice");
    assert.deepEqual(state.playing, [{ duration: 2000, gain: 0.5, out: true }]);
    assert.equal(state.resumes, 0);
    await page.locator("#mute").click();
    await page.reload();
    await page.getByText("Sound muted.").waitFor();
    const muted = await until(page, s => s.started.length > 0, "muted reload");
    assert.equal(muted.started[0]?.gain, 0);
    await page.locator("summary").click();
    await page.locator("#reset").click();
    await page.getByText(off).waitFor();
    assert.deepEqual((await sound(page)).playing, []);
    await page.locator("summary").click();
    // The sound panel keeps 44 px buttons and fits 320 px at 200% text size.
    for (const id of ["sound-on", "mute"]) {
      await page.evaluate(id => {
        (document.getElementById(id) as HTMLElement).hidden = false;
      }, id);
      const box = await page.locator(`#${id}`).boundingBox();
      assert((box?.height ?? 0) >= 44, `${id} is ${box?.height} px high`);
    }
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const fit = await page.evaluate(() => {
      const panel = document.getElementById("sound") as HTMLElement;
      const parts = [...panel.querySelectorAll<HTMLElement>("legend, p, button, label, input, output")];
      return {
        overflow: panel.scrollWidth - panel.clientWidth,
        outside: parts
          .filter(part => {
            const box = part.getBoundingClientRect();
            return box.left < 0 || box.right > document.documentElement.clientWidth;
          })
          .map(part => part.id || part.textContent),
      };
    });
    assert.deepEqual(fit, { overflow: 0, outside: [] });
  } finally {
    await page.context().close();
  }
  const none = await open(browser, url, errors, "none");
  try {
    await none
      .locator("#sound-note")
      .getByText("Sound is unavailable. The game continues without it.")
      .waitFor();
    assert.equal(await none.locator("#sound").evaluate(panel => panel.matches(":disabled")), true);
    assert.equal(await none.locator("#mute").isDisabled(), true);
    assert.equal(await none.locator("#sound-on").isHidden(), true);
    await none.keyboard.press("m");
    assert.equal(await none.locator("#mute").getAttribute("aria-pressed"), "false");
  } finally {
    await none.context().close();
  }
}

/**
 * Check the sound choice, blocked playback, a failed clip and its retry, independent volumes, mute, one
 * track per scene and cleanup. Chromium runs with the autoplay policy that requires a gesture, as on a phone.
 */
export async function checkAudio(browser: Browser, url: string) {
  const errors: string[] = [];
  await checkChoice(browser, url, errors);
  const first = await open(browser, url, errors);
  const second = await open(browser, url, errors);
  const note = first.locator("#sound-note");
  const mute = first.getByRole("button", { name: "Mute" });
  let themeLoads = 0;
  first.on("request", request => {
    if (new URL(request.url()).pathname === "/assets/theme") themeLoads++;
  });
  try {
    await first.getByText("Player 1 · Your turn").waitFor();
    await second.getByText("Player 2 · Rival’s turn").waitFor();
    // Before the player chooses sound, nothing starts.
    await note.getByText(off).waitFor();
    assert.equal(await first.locator("#sound-on").isVisible(), true);
    assert.deepEqual(await sound(first), {
      started: [],
      playing: [],
      effects: 0,
      resumes: 0,
      context: "suspended",
    });

    // A scripted click is no gesture. The page reports blocked sound and the game continues.
    await tap(first, "#sound-on");
    await note.getByText("The browser blocked sound. Use a game control to turn sound on.").waitFor();
    assert.deepEqual((await sound(first)).started, []);
    await tap(first, "#reset");
    await note.getByText(off).waitFor();
    await tap(first, "#sound-on");
    await note.getByText("The browser blocked sound. Use a game control to turn sound on.").waitFor();
    await tap(first, "#one");
    await second.getByText("10 lights left").waitFor();
    // A real click on a move does not ask the browser for sound before the player chooses it.
    await second.locator("#one").click();
    await first.getByText("9 lights left").waitFor();
    assert.deepEqual(await sound(second), {
      started: [],
      playing: [],
      effects: 0,
      resumes: 0,
      context: "suspended",
    });

    // A key press is a gesture. The music clip fails, sound runs and the game continues without the clip.
    await first.route("**/assets/theme", route => route.fulfill({ status: 404, body: "" }));
    await first.keyboard.press("1");
    await second.getByText("8 lights left").waitFor();
    await note.getByText("Cannot play “theme”. The game continues without it.").waitFor();
    await first.getByRole("button", { name: "Retry sound" }).waitFor();
    assert.equal((await sound(first)).context, "running");

    // When Web Audio stops, focus leaves the disabled sound controls for the first enabled game button.
    await second.locator("#sound-on").focus();
    await second.evaluate(() => (window as unknown as { closeAudio: () => Promise<void> }).closeAudio());
    await second
      .locator("#sound-note")
      .getByText("Sound is unavailable. The game continues without it.")
      .waitFor();
    assert.equal(await second.locator("#sound").evaluate(panel => panel.matches(":disabled")), true);
    assert.equal(await focused(second), "one");
    await tap(second, "#two");
    await first.getByText("6 lights left").waitFor();
    // The rival's move plays the chime at the default effect volume of 80%.
    const chime = { loop: false, duration: 3000, gain: 0.8, out: true };
    let state = await until(first, state => state.started.length > 0, "chime after the rival's move");
    assert.deepEqual(state.started.at(-1), chime);
    assert.deepEqual((await sound(second)).started, []);

    // Moves while sound runs never load the failed theme again. Only Retry sound does.
    await first.locator("#one").click();
    await second.getByText("5 lights left").waitFor();
    await tap(second, "#one");
    await first.getByText("4 lights left").waitFor();
    await first.keyboard.press("1");
    await second.getByText("3 lights left").waitFor();
    await tap(second, "#one");
    await first.getByText("2 lights left").waitFor();
    assert.equal(themeLoads, 1);
    await note.getByText("Cannot play “theme”. The game continues without it.").waitFor();

    // The retry loads the clip again and starts the theme at the default music volume of 50%.
    await first.unroute("**/assets/theme");
    await first.getByRole("button", { name: "Retry sound" }).click();
    await note.getByText("Music: theme.").waitFor();
    assert.equal(themeLoads, 2);
    assert.equal(await first.locator("#sound-on").isHidden(), true);
    assert.equal(await focused(first), "mute");
    state = await until(first, state => state.playing.length === 1, "theme after retry");
    assert.deepEqual(state.playing, [{ duration: 2000, gain: 0.5, out: true }]);

    // Each slider changes one channel. The other channel keeps its value.
    const level = (channel: string) => first.locator(`#${channel}-level`).textContent();
    await first.locator("#music").fill("20");
    assert.deepEqual([await level("music"), await level("effects")], ["20%", "80%"]);
    await until(first, state => state.playing[0]?.gain === 0.2, "music at 20%");
    await first.locator("#effects").fill("40");
    assert.deepEqual([await level("music"), await level("effects")], ["20%", "40%"]);
    assert.deepEqual(await saved(first), { on: true, muted: false, music: 0.2, effects: 0.4 });
    // Gain changes ramp over a few milliseconds. Let the effects gain reach 40% before the move.
    await first.waitForFunction(() => (window as unknown as { gains: () => number[] }).gains().includes(0.4));
    await first.locator("#one").click();
    await first.getByText("1 light left").waitFor();
    state = await until(first, state => state.started.at(-1)?.gain === 0.4, "chime at the new volume");
    assert.deepEqual(state.started.at(-1), { ...chime, gain: 0.4 });
    assert.deepEqual(state.playing, [{ duration: 2000, gain: 0.2, out: true }]);

    // Mute keeps its name and reports its state. It silences the same theme source.
    await mute.click();
    assert.equal(await mute.getAttribute("aria-pressed"), "true");
    await until(first, state => state.playing[0]?.gain === 0, "muted theme");
    // M toggles it, also with Shift. Ctrl+M does nothing.
    await first.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await first.keyboard.press("m");
    assert.equal(await mute.getAttribute("aria-pressed"), "false");
    await first.keyboard.press("Control+m");
    assert.equal(await mute.getAttribute("aria-pressed"), "false");
    await first.keyboard.press("Shift+M");
    assert.equal(await mute.getAttribute("aria-pressed"), "true");
    assert.equal((await saved(first)).muted, true);
    await first.keyboard.press("m");
    state = await until(first, state => state.playing[0]?.gain === 0.2, "unmuted theme");
    assert.equal(state.started.filter(start => start.loop).length, 1);

    // Play to the end. The finale replaces the theme, and a new match brings the theme back.
    await tap(second, "#one");
    await first.getByText("0 lights left").waitFor();
    await first.getByText("Player 1 · Your rival won.").waitFor();
    state = await until(first, state => state.playing[0]?.duration === 1500, "finale after the win");
    assert.deepEqual(state.playing, [{ duration: 1500, gain: 0.2, out: true }]);
    assert(state.effects > 0);
    await first.getByRole("button", { name: "Play again" }).click();
    await first.getByText("11 lights left").waitFor();
    state = await until(first, state => state.playing[0]?.duration === 2000, "theme after a new match");
    assert.deepEqual(state.playing, [{ duration: 2000, gain: 0.2, out: true }]);
    // The new match stopped the chimes, which would otherwise sound for three seconds.
    assert.equal(state.effects, 0);
    assert.deepEqual(
      state.started.filter(start => start.loop).map(start => start.duration),
      [2000, 1500, 2000],
    );
    assert.deepEqual((await sound(second)).started, []);

    // An unload stops all sound and closes the context. The back-forward cache keeps it.
    if (await first.locator("#one").isEnabled()) await first.locator("#one").click();
    else await tap(second, "#one");
    await first.getByText("10 lights left").waitFor();
    await until(first, state => state.effects === 1, "chime before the unload");
    await first.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
    state = await sound(first);
    assert.deepEqual([state.playing.length, state.effects], [1, 1]);
    await first.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })));
    state = await until(first, state => state.context === "closed", "closed context after unload");
    assert.deepEqual([state.playing, state.effects], [[], 0]);
    assert.equal(await note.textContent(), "Sound is off.");

    // The next visit keeps the choice and both volumes. Sound waits for a game control.
    await first.reload();
    // The note names the button that the page shows.
    await note.getByText("Select Sound on to start sound.").waitFor();
    assert.equal(await first.locator("#sound-on").textContent(), "Sound on");
    assert.equal(await first.locator("#sound-on").isVisible(), true);
    assert.deepEqual(
      [await first.locator("#music").inputValue(), await first.locator("#effects").inputValue()],
      ["20", "40"],
    );
    assert.equal(await mute.getAttribute("aria-pressed"), "false");
    assert.deepEqual((await sound(first)).started, []);
    assert.deepEqual(errors, []);
  } finally {
    await first.context().close();
    await second.context().close();
  }
}

/** Retry sound works after a failed asset list, and a note about a clip goes when it no longer applies. */
async function checkRecovery(browser: Browser, url: string) {
  const errors: string[] = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", error => errors.push(error.message));
  const note = page.locator("#sound-note");
  const failed = (clip: string) =>
    note.getByText(`Cannot play “${clip}”. The game continues without it.`).waitFor();
  const retry = page.getByRole("button", { name: "Retry sound" });
  const lose = (path: string) => page.route(path, route => route.abort(), { times: 1 });
  // Drive the snapshots directly, so the check needs no second player.
  await page.route("**/simwren-client.js", route =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export function connect(draw) {
        window.show = (lights, winner = null) =>
          draw({ slot: 0, connected: [true, true], state: { match: 1, turn: 0, lights, winner } });
        return { send() {} };
      }`,
    }),
  );
  const show = (lights: number, winner: number | null = null) =>
    page.evaluate(`window.show(${lights}, ${winner})`);
  try {
    await lose("**/simwren-assets.json");
    const lost = page.waitForEvent("requestfailed");
    await page.goto(url);
    await lost;
    await show(11);
    await page.getByRole("button", { name: "Sound on" }).click();
    await note.getByText("Music: theme.").waitFor();
    assert.equal(await page.locator("#sound-on").isHidden(), true);

    // The chime fails once. The next move loads and plays it.
    await lose("**/assets/chime");
    await show(10);
    await failed("chime");
    await retry.waitFor();
    await show(9);
    await note.getByText("Music: theme.").waitFor();
    assert.equal(await page.locator("#sound-on").isHidden(), true);

    // The theme fails at the next visit. A chime that plays does not hide that, and the finale ends it.
    await page.reload();
    await lose("**/assets/theme");
    await show(9);
    await failed("theme");
    await lose("**/assets/chime");
    await show(8);
    await failed("chime");
    await show(7);
    await failed("theme");
    await retry.waitFor();
    await show(0, 0);
    await note.getByText("Music: finale.").waitFor();
    assert.equal(await page.locator("#sound-on").isHidden(), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function checkPreferences(browser: Browser, url: string) {
  const context = await browser.newContext({ reducedMotion: "reduce", hasTouch: true });
  try {
    // Exercise the private lobby callbacks without a reload or another server.
    const lobby = await context.newPage();
    await lobby.route("**/simwren-client.js", route =>
      route.fulfill({
        contentType: "text/javascript",
        body: `export function connect(draw, close) {
        window.admit = slot => draw({slot, connected:[true,true], state:{match:1,turn:0,lights:0,winner:1}});
        window.leave = () => close("disconnected");
        return {send(){}};
      }`,
      }),
    );
    await lobby.goto(url);
    await lobby.waitForFunction(() => "admit" in window);
    await lobby.evaluate("window.admit(0)");
    await lobby.locator("summary").click();
    await lobby.locator("#one-key").selectOption("z");
    await lobby.locator("#mute-key").selectOption("q");
    assert.equal(await lobby.locator("#mute-hint").textContent(), "Q");
    await lobby.evaluate("window.leave()");
    assert(await lobby.locator("details").evaluate(node => node.hasAttribute("inert")));
    await lobby.evaluate("window.admit(1)");
    assert.equal(await lobby.locator("#one-key").inputValue(), "1");
    assert.match(await lobby.locator("#cue").innerText(), /Finale/);
    await lobby.locator("#reset").click();
    await lobby.evaluate("window.leave();window.admit(0)");
    assert.equal(await lobby.locator("#one-key").inputValue(), "z");
    await lobby.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new Error("Storage unavailable");
      };
    });
    await lobby.locator("#one-key").selectOption("y");
    await lobby.evaluate("window.leave()");
    assert.equal(await lobby.locator("#sound-note").textContent(), "Sound is off.");
    await lobby.evaluate("window.admit(1)");
    assert.equal(await lobby.locator("#one-key").inputValue(), "1");
    await lobby.evaluate("window.leave();window.admit(0)");
    assert.equal(await lobby.locator("#one-key").inputValue(), "y");
    await lobby.evaluate(() => localStorage.clear());
    await lobby.close();
    const a = await context.newPage();
    await a.goto(url);
    await a.getByText("Player 1 · Open a second tab to play.").waitFor();
    const b = await context.newPage();
    await b.goto(url);
    await a.locator("#one:enabled").waitFor();
    for (const id of ["one", "two", "sound-on", "mute", "music", "effects"]) {
      await a.keyboard.press("Tab");
      assert.equal(await focused(a), id);
    }
    await a.keyboard.press("Tab");
    assert(await a.locator("summary:focus").count());
    await a.keyboard.press("Enter");
    await a.keyboard.press("Tab");
    assert.equal(await focused(a), "captions");
    assert(await a.locator("#reduce").isChecked());
    assert(await a.locator('#one-key option[value="2"]').isDisabled());
    assert(await a.locator('#one-gamepad option[value="1"]').isDisabled());
    // Type the option. On macOS an arrow key opens the list and does not change the value.
    await a.locator("#one-gamepad").press("2");
    assert.equal(await a.locator("#one-gamepad").inputValue(), "2");
    await a.locator("#one-key").selectOption("x");
    await a.locator("#two-gamepad").selectOption("6");
    await a.locator("#first").selectOption("two");
    await a.locator("#palette").selectOption("contrast");
    await a.locator("#scale").selectOption("2");
    await a.reload();
    await a.locator("#two:enabled").waitFor();
    assert.equal(await a.locator("#moves button").first().getAttribute("id"), "two");
    assert.equal(await a.locator("#one").getAttribute("aria-keyshortcuts"), "x");
    assert.equal(await b.locator("#one").getAttribute("aria-keyshortcuts"), "1");
    assert.equal(await a.locator("#two-gamepad").inputValue(), "6");
    assert.equal(await a.locator("body").getAttribute("data-palette"), "contrast");
    await a.setViewportSize({ width: 320, height: 568 });
    await a.locator("summary").press("Enter");
    await a.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    assert.equal(await a.locator("#cue").evaluate(n => getComputedStyle(n).fontSize), "64px");
    assert(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await a.locator("summary").press("Enter");
    for (let i = 0; i < 11; i++) {
      const player = i % 2 === 0 ? a : b;
      await player.locator("#one:enabled").waitFor();
      await player.keyboard.press(player === a ? "x" : "1");
      await a
        .locator("#count")
        .getByText(new RegExp("^" + (10 - i) + " light"))
        .waitFor();
      assert.equal(await a.locator("#lights").evaluate(n => n.getAnimations().length), 0);
    }
    await a.getByText("Player 1 · You won!").waitFor();
    assert.match(await a.locator("#cue").innerText(), /^You: .*Finale/);
    await b.getByText("Player 2 · Your rival won.").waitFor();
    assert.match(await b.locator("#cue").innerText(), /^Rival: .*Finale/);
    assert.equal(await a.locator("#sound-note").innerText(), off);
    await a.keyboard.press("r");
    await a.locator("#two:enabled").waitFor();
    await a.locator("#moves button").first().tap();
    await b.getByText("9 lights left").waitFor();
    await b.keyboard.press("1");
    await a.getByText("8 lights left", { exact: true }).waitFor();
    await a.locator("#two:enabled").waitFor();
    await a.bringToFront();
    await a.locator("#two").focus();
    await a.waitForFunction(() => document.hasFocus() && document.visibilityState === "visible");
    await fakeGamepad(a);
    await gamepad(a, 6, true);
    await gamepad(a, 6, false);
    await b.getByText("6 lights left").waitFor();
    await a.locator("summary").press("Enter");
    await a.locator("#reset").press("Enter");
    await a.reload();
    await a.locator('#one[aria-keyshortcuts="1"]').waitFor();
    assert.equal(await a.locator("#scale").inputValue(), "1");
  } finally {
    await context.close();
  }
}

/** Generate a game, add the audio example and check it through simwren dev in a fresh Chromium. */
export async function audioGame() {
  const root = mkdtempSync(join(tmpdir(), "simwren audio "));
  const cwd = join(root, "audio game");
  const flags = { encoding: "utf8", timeout: 45000 } as const;
  const browser = await launchChrome({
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
      const url = `http://127.0.0.1:${JSON.parse(line).port}/`;
      await checkPreferences(browser, url);
      await checkRecovery(browser, url);
      await checkAudio(browser, url);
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
  await audioGame();
  console.log("Audio passed blocked playback, retry, volumes, mute, scene changes and cleanup.");
}
