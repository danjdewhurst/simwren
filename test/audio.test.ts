import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Assets } from "../src/client/assets.ts";
import { type AudioProblem, bindSound, createAudio, tone } from "../src/client/audio.ts";

// A minimal Web Audio stand-in. It records each node, its links and the sources that sound now.
class Node {
  readonly kind: string;
  links = new Set<Node>();
  constructor(kind: string) {
    this.kind = kind;
  }
  connect(target: Node) {
    this.links.add(target);
  }
  disconnect() {
    this.links.clear();
  }
}

// Gain changes apply at once here. The real module ramps them with setTargetAtTime.
class Param {
  value = 1;
  targets: number[] = [];
  cancelScheduledValues() {}
  setTargetAtTime(value: number) {
    this.targets.push(value);
    this.value = value;
  }
}

class Gain extends Node {
  gain = new Param();
  constructor() {
    super("gain");
  }
}

class Source extends Node {
  buffer: { name: string } | null = null;
  loop = false;
  started = false;
  stopped = false;
  private ended: (() => void)[] = [];
  constructor() {
    super("source");
  }
  start() {
    this.started = true;
  }
  stopAt: number | undefined;
  stop(when?: number) {
    if (!this.started) throw new DOMException("Not started", "InvalidStateError");
    this.stopped = true;
    this.stopAt = when;
  }
  addEventListener(_type: "ended", listener: () => void) {
    this.ended.push(listener);
  }
  end() {
    this.stopped = true;
    for (const listener of this.ended) listener();
  }
}

class Context {
  state: "suspended" | "running" | "closed" = "suspended";
  destination = new Node("destination");
  currentTime = 0;
  sources: Source[] = [];
  gains: Gain[] = [];
  resumes = 0;
  // A resume succeeds only after a gesture. Without one, Chromium keeps the promise pending.
  gesture = false;
  // Replace the resume behaviour, for example to reject or to resolve late.
  onresume: (() => Promise<void>) | null = null;
  private listeners = new Set<() => void>();
  createGain() {
    const gain = Object.assign(new Gain(), { context: this });
    this.gains.push(gain);
    return gain;
  }
  createBufferSource() {
    const source = new Source();
    this.sources.push(source);
    return source;
  }
  resume() {
    this.resumes++;
    if (this.onresume) return this.onresume();
    if (!this.gesture) return new Promise<void>(() => {});
    this.change("running");
    return Promise.resolve();
  }
  async close() {
    this.change("closed");
  }
  change(state: Context["state"]) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  addEventListener(_type: "statechange", listener: () => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: "statechange", listener: () => void) {
    this.listeners.delete(listener);
  }
  get listening() {
    return this.listeners.size;
  }
  /** Sources that sound now, with the product of the gains between each one and the destination. */
  sounding() {
    return this.sources
      .filter(source => source.started && !source.stopped)
      .map(source => {
        let gain = 1;
        let node = [...source.links][0];
        while (node instanceof Gain) {
          gain *= node.gain.value;
          node = [...node.links][0];
        }
        return { name: source.buffer?.name, loop: source.loop, gain, out: node === this.destination };
      });
  }
}

interface Setup {
  muted?: boolean;
  music?: number;
  effects?: number;
  onproblem?: (problem: AudioProblem) => void;
  onchange?: () => void;
  state?: Context["state"];
}

function setup(options: Setup = {}) {
  const context = new Context();
  if (options.state) context.state = options.state;
  const loads: string[] = [];
  const failing = new Set<string>();
  const gates = new Map<string, Promise<void>>();
  const assets: Pick<Assets, "audio"> = {
    async audio(name, target) {
      assert.equal(target, context);
      loads.push(name);
      await gates.get(name);
      if (failing.has(name)) throw new Error(`HTTP 404 for ${name}`);
      return { name } as unknown as AudioBuffer;
    },
  };
  const problems: AudioProblem[] = [];
  let changes = 0;
  const audio = createAudio(assets, {
    ...options,
    context: context as unknown as AudioContext,
    onproblem: problem => {
      problems.push(problem);
      options.onproblem?.(problem);
    },
    onchange: () => {
      changes++;
      options.onchange?.();
    },
  });
  const hold = (name: string) => {
    let open = () => {};
    gates.set(
      name,
      new Promise(resolve => {
        open = resolve;
      }),
    );
    return () => {
      gates.delete(name);
      open();
    };
  };
  return { audio, context, loads, failing, problems, hold, changes: () => changes };
}

/** Pass the 250 ms that unlock waits for a gesture. */
async function endWait(t: TestContext, unlock: Promise<boolean>) {
  await settle();
  t.mock.timers.tick(250);
  return unlock;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("blocked playback keeps the music request and starts it after a gesture", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { audio, context, problems } = setup();
  assert.equal(audio.status, "locked");
  assert.equal(await audio.music("theme"), false);
  assert.equal(audio.track, "theme");
  assert.equal(audio.playing, null);
  assert.equal(await audio.effect("chime"), false);
  // Without a gesture the browser keeps resume pending. Unlock gives up and reports it.
  assert.equal(await endWait(t, audio.unlock()), false);
  assert.deepEqual(
    problems.map(problem => [problem.code, problem.asset]),
    [["blocked", null]],
  );
  assert.equal(problems[0]?.message, "The browser blocked sound. Use a game control to turn sound on.");
  assert.deepEqual(context.sounding(), []);
  context.gesture = true;
  assert.equal(await audio.unlock(), true);
  await settle();
  assert.equal(audio.status, "running");
  assert.equal(audio.playing, "theme");
  assert.deepEqual(context.sounding(), [{ name: "theme", loop: true, gain: 1, out: true }]);
  assert.equal(await audio.effect("chime"), true);
  assert.deepEqual(
    context.sounding().map(sound => [sound.name, sound.loop]),
    [
      ["theme", true],
      ["chime", false],
    ],
  );
});

test("a context that runs again by itself starts the requested track once", async () => {
  const { audio, context } = setup();
  void audio.music("theme");
  context.change("running");
  await settle();
  assert.equal(audio.playing, "theme");
  // The device interrupts audio and resumes it. The paused track continues, so nothing starts twice.
  context.change("suspended");
  assert.equal(audio.status, "locked");
  context.change("running");
  await settle();
  assert.equal(context.sources.length, 1);
  assert.deepEqual(
    context.sounding().map(sound => sound.name),
    ["theme"],
  );
});

test("an unavailable clip reports a problem, keeps the game going and loads again on retry", async () => {
  const { audio, context, failing, problems, loads } = setup();
  context.change("running");
  failing.add("theme").add("chime");
  assert.equal(await audio.music("theme"), false);
  assert.equal(await audio.effect("chime"), false);
  assert.deepEqual(
    problems.map(problem => [problem.code, problem.asset]),
    [
      ["unavailable", "theme"],
      ["unavailable", "chime"],
    ],
  );
  assert.match(
    problems[0]?.message ?? "",
    /Cannot play audio "theme"\. The game continues without it\. HTTP 404/,
  );
  assert.equal(audio.track, "theme");
  assert.equal(audio.playing, null);
  assert.deepEqual(context.sounding(), []);
  failing.clear();
  // A gesture retries the requested track.
  assert.equal(await audio.unlock(), true);
  await settle();
  assert.equal(audio.playing, "theme");
  assert.equal(await audio.effect("chime"), true);
  assert.deepEqual(loads, ["theme", "chime", "theme", "chime"]);
  assert.deepEqual(
    context.sounding().map(sound => sound.name),
    ["theme", "chime"],
  );
});

test("without Web Audio the module reports one problem and every call resolves false", async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: class {
      constructor() {
        throw new Error("No audio device");
      }
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "AudioContext", previous);
    else delete (globalThis as { AudioContext?: unknown }).AudioContext;
  });
  const problems: AudioProblem[] = [];
  const audio = createAudio(
    { audio: () => assert.fail("No load without a context.") },
    {
      onproblem: problem => problems.push(problem),
    },
  );
  assert.equal(audio.status, "unavailable");
  assert.deepEqual(
    problems.map(problem => [problem.code, problem.asset]),
    [["unavailable", null]],
  );
  assert.equal(await audio.unlock(), false);
  assert.equal(await audio.music("theme"), false);
  assert.equal(await audio.effect("chime"), false);
  assert.equal(audio.setVolume("music", 0.5), 0.5);
  audio.mute(true);
  assert.equal(audio.muted, true);
  await audio.close();
  assert.equal(audio.status, "closed");
});

test("mute silences both channels and keeps the music position", async () => {
  const { audio, context } = setup({ music: 0.5, effects: 0.8 });
  context.change("running");
  await audio.music("theme");
  await audio.effect("chime");
  const gains = () => context.sounding().map(sound => [sound.name, sound.gain]);
  assert.deepEqual(gains(), [
    ["theme", 0.5],
    ["chime", 0.8],
  ]);
  audio.mute(true);
  assert.equal(audio.muted, true);
  assert.deepEqual(gains(), [
    ["theme", 0],
    ["chime", 0],
  ]);
  // The same source continues, so unmute resumes the track where it is.
  audio.mute(false);
  assert.deepEqual(gains(), [
    ["theme", 0.5],
    ["chime", 0.8],
  ]);
  assert.equal(context.sources.length, 2);
  // A game can start muted. Volumes stay as set while muted.
  const quiet = setup({ muted: true });
  quiet.context.change("running");
  await quiet.audio.music("theme");
  quiet.audio.setVolume("music", 0.25);
  assert.deepEqual(
    quiet.context.sounding().map(sound => sound.gain),
    [0],
  );
  quiet.audio.mute(false);
  assert.deepEqual(
    quiet.context.sounding().map(sound => sound.gain),
    [0.25],
  );
});

test("each channel volume changes alone and stays from 0 to 1", async () => {
  const { audio, context, changes } = setup();
  context.change("running");
  await audio.music("theme");
  await audio.effect("chime");
  const before = changes();
  assert.equal(audio.setVolume("music", 0.3), 0.3);
  assert.deepEqual(
    context.sounding().map(sound => sound.gain),
    [0.3, 1],
  );
  assert.equal(audio.setVolume("effects", 0.6), 0.6);
  assert.deepEqual(
    context.sounding().map(sound => sound.gain),
    [0.3, 0.6],
  );
  assert.equal(changes(), before + 2);
  for (const [value, expected] of [
    [-0.5, 0],
    [0, 0],
    [1, 1],
    [1.5, 1],
    [Number.POSITIVE_INFINITY, 1],
    [Number.NEGATIVE_INFINITY, 0],
  ] as const) {
    assert.equal(audio.setVolume("music", value), expected);
    assert.equal(audio.volume("music"), expected);
  }
  assert.equal(audio.volume("effects"), 0.6);
  for (const value of [Number.NaN, "0.5", null, undefined]) {
    assert.throws(() => audio.setVolume("music", value as number), /number from 0 to 1 for the music volume/);
  }
  assert.throws(() => audio.setVolume("voice" as "music", 0.5), /"music" or "effects"/);
  assert.throws(() => audio.volume("voice" as "music"), RangeError);
  assert.equal(audio.volume("music"), 0);
  assert.throws(() => setup({ effects: Number.NaN }), /effects volume/);
  assert.equal(setup({ music: 2, effects: -1 }).audio.volume("music"), 1);
  assert.equal(setup({ music: 2, effects: -1 }).audio.volume("effects"), 0);
});

test("a scene change replaces the music and never leaves two tracks playing", async () => {
  const { audio, context, loads, hold } = setup();
  context.change("running");
  await audio.music("theme");
  // Each snapshot asks for the scene's track again. The playing track does not restart.
  for (let index = 0; index < 3; index++) assert.equal(await audio.music("theme"), true);
  assert.equal(context.sources.length, 1);
  await audio.music("finale");
  assert.deepEqual(
    context.sounding().map(sound => sound.name),
    ["finale"],
  );
  // Two quick scene changes while a track loads: only the last request starts.
  const release = hold("theme");
  const first = audio.music("theme");
  const again = audio.music("theme");
  const last = audio.music("finale");
  release();
  assert.deepEqual(await Promise.all([first, again, last]), [false, false, true]);
  assert.deepEqual(
    context.sounding().map(sound => sound.name),
    ["finale"],
  );
  assert.deepEqual(loads, ["theme", "finale", "theme", "finale"]);
  // A load that finishes after the scene ends never starts.
  const late = hold("theme");
  const stopped = audio.music("theme");
  void audio.music(null);
  late();
  assert.equal(await stopped, false);
  assert.equal(audio.track, null);
  assert.equal(audio.playing, null);
  assert.deepEqual(context.sounding(), []);
});

test("stopEffects ends a scene's clips and close stops all sound once", async () => {
  const { audio, context } = setup();
  context.change("running");
  await audio.music("theme");
  await audio.effect("chime");
  await audio.effect("chime");
  // A clip that ends by itself leaves the active set.
  context.sources[1]?.end();
  audio.stopEffects();
  assert.deepEqual(
    context.sounding().map(sound => sound.name),
    ["theme"],
  );
  await audio.effect("chime");
  await audio.close();
  assert.equal(audio.status, "closed");
  assert.equal(audio.track, null);
  assert.equal(audio.playing, null);
  assert.deepEqual(context.sounding(), []);
  assert(context.sources.every(source => source.links.size === 0));
  // The master, channel and track gains all leave the graph.
  assert.equal(context.gains.length, 4);
  assert(context.gains.every(gain => gain.links.size === 0));
  assert.equal(context.listening, 0);
  // A context from the caller stays open.
  assert.equal(context.state, "running");
  await audio.close();
  assert.equal(await audio.music("theme"), false);
  assert.equal(await audio.effect("chime"), false);
  assert.equal(await audio.unlock(), false);
  assert.equal(context.sources.length, 4);
});

test("close during a load keeps the late track silent and closes an owned context", async t => {
  const contexts: Context[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: class extends Context {
      constructor() {
        super();
        contexts.push(this);
      }
    },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "AudioContext", previous);
    else delete (globalThis as { AudioContext?: unknown }).AudioContext;
  });
  let open = () => {};
  const gate = new Promise<void>(resolve => {
    open = resolve;
  });
  const audio = createAudio({
    async audio(name) {
      await gate;
      return { name } as unknown as AudioBuffer;
    },
  });
  const context = contexts[0] as Context;
  context.change("running");
  const music = audio.music("theme");
  const effect = audio.effect("chime");
  await audio.close();
  open();
  assert.deepEqual(await Promise.all([music, effect]), [false, false]);
  assert.equal(context.state, "closed");
  assert.deepEqual(context.sources, []);
});

test("music and effect names must be strings", async () => {
  const { audio } = setup();
  await assert.rejects(audio.music(3 as unknown as string), /asset name or null/);
  await assert.rejects(audio.effect(null as unknown as string), /asset name to effect/);
});

test("a failed track loads once per request until an unlock or another name", async () => {
  const { audio, context, failing, problems, loads } = setup();
  context.change("running");
  failing.add("theme");
  // A snapshot handler asks for the scene track many times per second.
  for (let index = 0; index < 3; index++) assert.equal(await audio.music("theme"), false);
  assert.deepEqual(loads, ["theme"]);
  assert.deepEqual(
    problems.map(problem => [problem.code, problem.asset]),
    [["unavailable", "theme"]],
  );
  // The next gesture tries again.
  assert.equal(await audio.unlock(), true);
  await settle();
  assert.deepEqual(loads, ["theme", "theme"]);
  assert.equal(problems.length, 2);
  // Another name and a return to the failed name load it again.
  await audio.music("finale");
  failing.clear();
  assert.equal(await audio.music("theme"), true);
  assert.deepEqual(loads, ["theme", "theme", "finale", "theme"]);
});

test("two requests for one name while it loads share one load and one track", async () => {
  const { audio, context, loads, hold } = setup();
  context.change("running");
  const release = hold("theme");
  const first = audio.music("theme");
  const second = audio.music("theme");
  release();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(loads, ["theme"]);
  assert.deepEqual(
    context.sounding().map(sound => sound.name),
    ["theme"],
  );
});

test("a scene change fades the old track out and starts the new one at once", async () => {
  const { audio, context } = setup();
  context.change("running");
  context.currentTime = 4;
  await audio.music("theme");
  await audio.music("finale");
  const [theme, finale] = context.sources;
  assert.equal(theme?.stopAt, 4.1);
  // The old track's own gain falls to 0 before it stops.
  assert.deepEqual(
    context.gains.map(gain => gain.gain.targets),
    [[], [], [], [0], []],
  );
  assert.equal(finale?.started, true);
  // When the old source ends, its nodes leave the graph.
  theme?.end();
  assert.equal(theme?.links.size, 0);
  assert.equal(context.gains[3]?.links.size, 0);
});

test("stopEffects cancels an effect whose clip still loads", async () => {
  const { audio, context, hold, problems } = setup();
  context.change("running");
  const release = hold("chime");
  const effect = audio.effect("chime");
  audio.stopEffects();
  release();
  assert.equal(await effect, false);
  assert.deepEqual(context.sources, []);
  // A new round plays again.
  assert.equal(await audio.effect("chime"), true);
  assert.deepEqual(problems, []);
});

test("a throwing callback goes to reportError and never blocks a retry", async t => {
  const reported: unknown[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "reportError");
  Object.defineProperty(globalThis, "reportError", {
    configurable: true,
    value: (error: unknown) => reported.push(error),
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "reportError", previous);
    else delete (globalThis as { reportError?: unknown }).reportError;
  });
  const { audio, context, failing, loads } = setup({
    onproblem: () => {
      throw new Error("problem handler");
    },
    onchange: () => {
      throw new Error("change handler");
    },
  });
  context.change("running");
  failing.add("theme");
  assert.equal(await audio.music("theme"), false);
  failing.clear();
  // The failed load cleared its pending entry, so the unlock loads the track again.
  assert.equal(await audio.unlock(), true);
  await settle();
  assert.equal(audio.playing, "theme");
  assert.deepEqual(loads, ["theme", "theme"]);
  assert.equal(audio.setVolume("music", 0.5), 0.5);
  audio.mute(true);
  const messages = reported.map(error => (error as Error).message);
  assert(messages.includes("problem handler"));
  assert(messages.includes("change handler"));
});

test("a failure for a replaced request or a closed player reports nothing", async () => {
  const { audio, context, failing, hold, problems } = setup();
  context.change("running");
  failing.add("theme").add("chime");
  const release = hold("theme");
  const stale = audio.music("theme");
  void audio.music("finale");
  release();
  assert.equal(await stale, false);
  assert.deepEqual(problems, []);
  const late = hold("chime");
  const effect = audio.effect("chime");
  await audio.close();
  late();
  assert.equal(await effect, false);
  assert.deepEqual(problems, []);
});

test("a context that another script closes is unavailable and unlock never resumes it", async () => {
  const { audio, context, problems } = setup();
  void audio.music("theme");
  context.change("closed");
  assert.equal(audio.status, "unavailable");
  assert.equal(await audio.unlock(), false);
  assert.equal(await audio.unlock(), false);
  assert.equal(context.resumes, 0);
  assert.deepEqual(
    problems.map(problem => [problem.code, problem.asset]),
    [["unavailable", null]],
  );
  // A context that is closed before the player exists reports the same way.
  const early = setup({ state: "closed" });
  assert.equal(early.audio.status, "unavailable");
  assert.equal(await early.audio.unlock(), false);
  assert.deepEqual(
    early.problems.map(problem => problem.code),
    ["unavailable"],
  );
});

test("a resume that rejects reports blocked", async () => {
  const { audio, context, problems } = setup();
  context.onresume = () => Promise.reject(new DOMException("Not allowed", "NotAllowedError"));
  assert.equal(await audio.unlock(), false);
  assert.deepEqual(
    problems.map(problem => problem.code),
    ["blocked"],
  );
  assert.equal(audio.status, "locked");
});

test("a resume that finishes after the wait reports blocked, then starts the track once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { audio, context, problems } = setup();
  let finish = () => {};
  context.onresume = () =>
    new Promise<void>(resolve => {
      finish = () => {
        context.change("running");
        resolve();
      };
    });
  void audio.music("theme");
  // The wait ends first. Sound can still start later through the state change.
  assert.equal(await endWait(t, audio.unlock()), false);
  assert.deepEqual(
    problems.map(problem => problem.code),
    ["blocked"],
  );
  finish();
  await settle();
  assert.equal(audio.status, "running");
  assert.equal(audio.playing, "theme");
  assert.equal(context.sources.length, 1);
});

test("a context that locks again during a load starts the track when it runs again", async () => {
  const { audio, context, hold } = setup();
  context.change("running");
  const release = hold("theme");
  const music = audio.music("theme");
  context.change("suspended");
  release();
  assert.equal(await music, false);
  assert.deepEqual(context.sources, []);
  assert.equal(audio.track, "theme");
  context.change("running");
  await settle();
  assert.equal(audio.playing, "theme");
  assert.equal(context.sources.length, 1);
});

test("close during the unlock wait resolves false without a blocked problem", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { audio, problems } = setup();
  const unlock = audio.unlock();
  await audio.close();
  assert.equal(await endWait(t, unlock), false);
  assert.deepEqual(problems, []);
});

test("volume and mute change nothing after close", async () => {
  const { audio, context, changes } = setup({ music: 0.5 });
  context.change("running");
  await audio.close();
  const before = changes();
  const targets = context.gains.map(gain => gain.gain.targets.length);
  assert.equal(audio.setVolume("music", 0.9), 0.5);
  assert.equal(audio.volume("music"), 0.5);
  audio.mute(true);
  assert.equal(audio.muted, false);
  assert.equal(changes(), before);
  assert.deepEqual(
    context.gains.map(gain => gain.gain.targets.length),
    targets,
  );
  assert.throws(() => audio.setVolume("music", Number.NaN), RangeError);
});

test("a music request from onchange during a scene change leaves one track that close can stop", async () => {
  let armed = false;
  let audio: ReturnType<typeof setup>["audio"] | undefined;
  const seen: (string | null)[] = [];
  const player = setup({
    onchange: () => {
      seen.push(audio?.track ?? null);
      // A handler that picks the next track as soon as the old one stops.
      if (armed && audio?.playing === null) {
        armed = false;
        void audio.music("night");
      }
    },
  });
  audio = player.audio;
  const { context } = player;
  context.change("running");
  await audio.music("theme");
  armed = true;
  seen.length = 0;
  await audio.music("finale");
  await settle();
  // The handler only sees the new request, and the latest request wins.
  assert.equal(seen.includes("theme"), false);
  assert.equal(audio.track, "night");
  assert.equal(audio.playing, "night");
  assert.deepEqual(
    context.sounding().map(sound => sound.name),
    ["night"],
  );
  await audio.close();
  assert.deepEqual(context.sounding(), []);
});

test("a context that another script closes releases the playing and fading tracks", async () => {
  let reported: string | null | undefined;
  let audio: ReturnType<typeof setup>["audio"] | undefined;
  const player = setup({ onchange: () => (reported = audio?.playing) });
  audio = player.audio;
  const { context } = player;
  context.change("running");
  await audio.music("theme");
  // The theme fades out while the finale plays.
  await audio.music("finale");
  const [theme, finale] = context.sources;
  context.change("closed");
  assert.equal(audio.status, "unavailable");
  assert.equal(audio.playing, null);
  assert.equal(reported, null);
  assert.equal(audio.track, "finale");
  assert.deepEqual(context.sounding(), []);
  for (const source of [theme, finale]) assert.equal(source?.links.size, 0);
  // Only the three channel gains stay connected until close.
  assert.equal(context.gains.filter(gain => gain.links.size > 0).length, 3);
  // A late ended event from the faded track changes nothing.
  theme?.end();
  await audio.close();
  assert.equal(context.gains.filter(gain => gain.links.size > 0).length, 0);
});

/** A context that records the schedule of each tone. Any other call fails. */
function toneContext(state: string, currentTime = 5) {
  const events: unknown[][] = [];
  const nodes: (Node & { end?: () => void })[] = [];
  const param = (name: string) => ({
    setValueAtTime: (value: number, time: number) => events.push([name, "set", value, time]),
    linearRampToValueAtTime: (value: number, time: number) => events.push([name, "linear", value, time]),
    exponentialRampToValueAtTime: (value: number, time: number) =>
      events.push([name, "exponential", value, time]),
  });
  const context = {
    state,
    currentTime,
    createOscillator() {
      const ended: (() => void)[] = [];
      const node = Object.assign(new Node("oscillator"), {
        type: "sine",
        frequency: param("frequency"),
        start: (time: number) => events.push(["start", time]),
        stop: (time: number) => events.push(["stop", time]),
        addEventListener(type: string, listener: () => void) {
          assert.equal(type, "ended");
          ended.push(listener);
        },
        end() {
          for (const listener of ended) listener();
        },
      });
      nodes.push(node);
      return node;
    },
    createGain() {
      const node = Object.assign(new Node("gain"), { gain: param("gain") });
      nodes.push(node);
      return node;
    },
  };
  const output = Object.assign(new Node("output"), { context });
  return { output: output as unknown as AudioNode, link: output as Node, events, nodes };
}

test("a tone schedules one sine with an envelope and releases its nodes", () => {
  const { output, link, events, nodes } = toneContext("running");
  tone(output, { from: 900, to: 1550, seconds: 0.25, volume: 0.5, at: 8 });
  assert.deepEqual(events, [
    ["frequency", "set", 900, 8],
    ["frequency", "exponential", 1550, 8.25],
    ["gain", "set", 0, 8],
    ["gain", "linear", 0.5, 8.012],
    ["gain", "exponential", 0.0001, 8.25],
    ["start", 8],
    ["stop", 8.25],
  ]);
  const [oscillator, envelope] = nodes;
  assert(oscillator && envelope);
  assert.equal(nodes.length, 2);
  assert.equal((oscillator as unknown as OscillatorNode).type, "sine");
  assert.deepEqual([...oscillator.links], [envelope]);
  assert.deepEqual([...envelope.links], [link]);
  oscillator.end?.();
  assert.equal(oscillator.links.size + envelope.links.size, 0);
});

test("a tone defaults to a steady 0.2 second note now and shortens its attack to fit", () => {
  const { output, events } = toneContext("running");
  tone(output, { from: 440 });
  assert.deepEqual(events, [
    ["frequency", "set", 440, 5],
    ["frequency", "exponential", 440, 5.2],
    ["gain", "set", 0, 5],
    ["gain", "linear", 0.1, 5.012],
    ["gain", "exponential", 0.0001, 5.2],
    ["start", 5],
    ["stop", 5.2],
  ]);
  events.length = 0;
  tone(output, { from: 440, seconds: 0.02, at: 0 });
  assert.deepEqual(events[3], ["gain", "linear", 0.1, 0.01]);
});

test("a tone does nothing while the context is not running", () => {
  for (const state of ["suspended", "interrupted", "closed"]) {
    const { output, nodes } = toneContext(state);
    tone(output, { from: 440 });
    assert.equal(nodes.length, 0, state);
  }
});

test("a tone accepts its bounds and rejects other values before it creates a node", () => {
  const accepted = [
    { from: 20, to: 20000, seconds: 0.02, volume: 1, at: 0 },
    { from: 20000, to: 20, seconds: 10, volume: 0.001 },
  ];
  for (const options of accepted) {
    const { output, nodes } = toneContext("running");
    tone(output, options);
    assert.equal(nodes.length, 2);
  }
  const rejected: Record<string, unknown[]> = {
    from: [undefined, null, "440", Number.NaN, 0, 19.9, 20001, Infinity],
    to: [null, "440", Number.NaN, -1, 19.9, 20001, Infinity],
    seconds: [null, "1", Number.NaN, 0, 0.019, 10.1, Infinity],
    volume: [null, "1", Number.NaN, 0, 0.0001, 0.00001, -0.1, 1.01, Infinity],
    at: [null, "1", Number.NaN, -0.1, Infinity],
  };
  // A locked context does not hide a mistake.
  for (const state of ["running", "suspended"]) {
    for (const [name, values] of Object.entries(rejected)) {
      for (const value of values) {
        const { output, nodes } = toneContext(state);
        assert.throws(
          () => tone(output, { from: 440, [name]: value }),
          (error: unknown) => error instanceof RangeError && error.message.includes(`the tone's ${name}.`),
          `${name}: ${String(value)}`,
        );
        assert.equal(nodes.length, 0);
      }
    }
  }
});

/** A sound button on a page whose contexts start as `start` says. */
function soundButton(
  t: TestContext,
  start: (context: Context) => void = context => (context.gesture = true),
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const contexts: Context[] = [];
  const before = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  function restore() {
    if (before) Object.defineProperty(globalThis, "AudioContext", before);
    else Reflect.deleteProperty(globalThis, "AudioContext");
  }
  t.after(restore);
  Object.defineProperty(globalThis, "AudioContext", {
    configurable: true,
    value: class extends Context {
      constructor() {
        super();
        start(this);
        contexts.push(this);
      }
    },
  });
  const view = new EventTarget();
  let pressed = "";
  const page = Object.assign(new EventTarget(), { defaultView: view, visibilityState: "visible" });
  const button = Object.assign(new EventTarget(), {
    ownerDocument: page,
    setAttribute(name: string, value: string) {
      assert.equal(name, "aria-pressed");
      pressed = value;
    },
  });
  const changes: (AudioNode | null)[] = [];
  const problems: AudioProblem[] = [];
  const sound = bindSound(button as unknown as HTMLButtonElement, {
    onchange: output => changes.push(output),
    onproblem: problem => problems.push(problem),
  });
  return {
    sound,
    view,
    contexts,
    changes,
    problems,
    click: () => button.dispatchEvent(new Event("click")),
    pressed: () => pressed,
    show(visible: boolean) {
      page.visibilityState = visible ? "visible" : "hidden";
      page.dispatchEvent(new Event("visibilitychange"));
    },
    states: () => contexts.map(context => context.state),
    /** Remove Web Audio from the page. */
    remove: () => Reflect.deleteProperty(globalThis, "AudioContext"),
  };
}

test("the sound button starts off and makes a new context for each start", async t => {
  const { sound, contexts, changes, problems, click, pressed, states } = soundButton(t);
  assert.deepEqual([pressed(), sound.output, contexts.length], ["false", null, 0]);
  // While sound is off, a tone does nothing, also with an invalid value.
  sound.tone({ from: 0 });
  sound.off();
  click();
  assert.equal(pressed(), "false");
  await settle();
  const first = sound.output;
  assert(first);
  assert.equal(pressed(), "true");
  assert.deepEqual([...(first as unknown as Gain).links], [contexts[0]?.destination]);
  assert.throws(() => sound.tone({ from: 0 }), RangeError);
  click();
  assert.deepEqual([pressed(), sound.output, states()], ["false", null, ["closed"]]);
  click();
  await settle();
  assert.notEqual(sound.output, first);
  assert.deepEqual(states(), ["closed", "running"]);
  assert.deepEqual(changes, [first, null, sound.output]);
  assert.deepEqual(problems, []);
});

test("a newer click replaces a start that still waits", async t => {
  const { sound, contexts, changes, problems, click, pressed, states } = soundButton(t, () => {});
  click();
  await settle();
  t.mock.timers.tick(1900);
  click();
  await settle();
  assert.deepEqual(states(), ["closed", "suspended"]);
  // The time limit of the first start passes. The second start still waits.
  t.mock.timers.tick(100);
  await settle();
  assert.deepEqual([sound.output, problems.length], [null, 0]);
  const [, second] = contexts;
  assert(second);
  second.change("running");
  t.mock.timers.tick(1900);
  await settle();
  assert(sound.output);
  assert.equal(pressed(), "true");
  assert.deepEqual([changes.length, problems.length], [1, 0]);
});

test("a refused start leaves sound off and reports one problem", async t => {
  const refusal = new DOMException("No", "NotAllowedError");
  let start = (_: Context) => {};
  const { sound, changes, problems, click, pressed, states, remove } = soundButton(t, context =>
    start(context),
  );
  // Chromium keeps a blocked resume pending.
  click();
  t.mock.timers.tick(1999);
  await settle();
  assert.equal(problems.length, 0);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual([problems.length, problems[0]?.code, problems[0]?.cause], [1, "blocked", undefined]);
  start = context => {
    context.onresume = () => Promise.reject(refusal);
  };
  click();
  await settle();
  assert.deepEqual([problems.length, problems[1]?.code, problems[1]?.cause], [2, "blocked", refusal]);
  assert.deepEqual(states(), ["closed", "closed"]);
  remove();
  click();
  await settle();
  assert.deepEqual([problems.length, problems[2]?.code, problems[2]?.asset], [3, "unavailable", null]);
  assert.deepEqual([pressed(), sound.output, changes.length], ["false", null, 0]);
});

test("sound that the browser stops starts again with the same output", async t => {
  const { sound, contexts, changes, problems, click, pressed, show } = soundButton(t);
  click();
  await settle();
  const { output } = sound;
  const [context] = contexts;
  assert(output && context);
  // While the player sees the page, ask at once.
  context.change("suspended");
  await settle();
  assert.deepEqual([context.state, context.resumes], ["running", 2]);
  // In the background, wait until the player returns.
  show(false);
  context.change("suspended");
  await settle();
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual([context.state, context.resumes, pressed()], ["suspended", 2, "true"]);
  show(true);
  await settle();
  assert.deepEqual([context.state, context.resumes, pressed()], ["running", 3, "true"]);
  assert.equal(sound.output, output);
  assert.deepEqual([changes, problems, contexts.length], [[output], [], 1]);
});

test("sound that stays silent goes off with one problem, and one click starts it again", async t => {
  const { sound, contexts, changes, problems, click, pressed, states } = soundButton(t);
  click();
  await settle();
  const first = sound.output;
  const [context] = contexts;
  assert(first && context);
  context.gesture = false;
  context.change("suspended");
  t.mock.timers.tick(1999);
  await settle();
  assert.equal(pressed(), "true");
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual([pressed(), sound.output, states()], ["false", null, ["closed"]]);
  assert.deepEqual(
    problems.map(problem => problem.code),
    ["blocked"],
  );
  click();
  await settle();
  assert.deepEqual([pressed(), states()], ["true", ["closed", "running"]]);

  // The player does not have to wait for the limit. A click while sound is silent starts it at once.
  const [, second] = contexts;
  assert(second);
  second.gesture = false;
  second.change("suspended");
  click();
  await settle();
  assert.deepEqual([pressed(), states()], ["true", ["closed", "closed", "running"]]);
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual([problems.length, changes.length, changes.at(-1)], [1, 5, sound.output]);
});

test("sound gets the full wait after the player returns to the page", async t => {
  const { sound, contexts, changes, problems, click, pressed, show } = soundButton(t);
  click();
  await settle();
  const { output } = sound;
  const [context] = contexts;
  assert(output && context);
  // A call stops sound while the page still shows. The player leaves and returns within the limit.
  context.gesture = false;
  context.change("suspended");
  t.mock.timers.tick(300);
  show(false);
  t.mock.timers.tick(1600);
  show(true);
  t.mock.timers.tick(1999);
  await settle();
  assert.deepEqual([pressed(), sound.output, problems], ["true", output, []]);
  context.change("running");
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual([pressed(), changes, problems], ["true", [output], []]);
});

test("a refused restart leaves sound on until the limit", async t => {
  const { sound, contexts, problems, click, pressed } = soundButton(t);
  click();
  await settle();
  const { output } = sound;
  const [context] = contexts;
  assert(output && context);
  const refusal = new DOMException("In a call", "InvalidStateError");
  context.onresume = () => Promise.reject(refusal);
  // The browser refuses during a short call and then starts sound itself.
  context.change("suspended");
  t.mock.timers.tick(1999);
  await settle();
  assert.deepEqual([pressed(), sound.output, problems], ["true", output, []]);
  context.change("running");
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual([pressed(), sound.output, problems], ["true", output, []]);
  context.change("suspended");
  await settle();
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual([pressed(), sound.output, context.state], ["false", null, "closed"]);
  assert.deepEqual([problems.length, problems[0]?.code, problems[0]?.cause], [1, "blocked", refusal]);
});

test("off, pagehide and unbind close the context, also during a start", async t => {
  const { sound, view, contexts, changes, problems, click, pressed, states } = soundButton(t);
  const ends = [() => sound.off(), () => view.dispatchEvent(new Event("pagehide")), () => sound.unbind()];
  for (const end of ends) {
    click();
    end();
    await settle();
    assert.deepEqual([sound.output, contexts.at(-1)?.state, changes.length], [null, "closed", 0]);
    if (end === ends[2]) break;
    click();
    await settle();
    assert.equal(changes.length, 1);
    end();
    assert.deepEqual([pressed(), sound.output, changes[1]], ["false", null, null]);
    changes.length = 0;
  }
  assert.deepEqual(states(), Array(5).fill("closed"));
  click();
  await settle();
  assert.equal(contexts.length, 5);
  assert.deepEqual(problems, []);
});

test("unbind turns running sound off", async t => {
  const { sound, changes, click, pressed, states } = soundButton(t);
  click();
  await settle();
  sound.unbind();
  sound.unbind();
  assert.deepEqual([pressed(), sound.output, states(), changes.at(-1)], ["false", null, ["closed"], null]);
  assert.equal(changes.length, 2);
});
