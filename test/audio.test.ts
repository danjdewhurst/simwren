import assert from "node:assert/strict";
import test from "node:test";
import type { Assets } from "../src/client/assets.ts";
import { type AudioProblem, createAudio } from "../src/client/audio.ts";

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

class Gain extends Node {
  gain = { value: 1 };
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
  stop() {
    if (!this.started) throw new DOMException("Not started", "InvalidStateError");
    this.stopped = true;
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
  sources: Source[] = [];
  // A resume succeeds only after a gesture. Without one, Chromium keeps the promise pending.
  gesture = false;
  private listeners = new Set<() => void>();
  createGain() {
    return new Gain();
  }
  createBufferSource() {
    const source = new Source();
    this.sources.push(source);
    return source;
  }
  resume() {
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

function setup(options: { muted?: boolean; music?: number; effects?: number } = {}) {
  const context = new Context();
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
    onproblem: problem => problems.push(problem),
    onchange: () => changes++,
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

const settle = () => new Promise(resolve => setImmediate(resolve));

test("blocked playback keeps the music request and starts it after a gesture", async () => {
  const { audio, context, problems } = setup();
  assert.equal(audio.status, "locked");
  assert.equal(await audio.music("theme"), false);
  assert.equal(audio.track, "theme");
  assert.equal(audio.playing, null);
  assert.equal(await audio.effect("chime"), false);
  // Without a gesture the browser keeps resume pending. Unlock gives up and reports it.
  assert.equal(await audio.unlock(), false);
  assert.deepEqual(
    problems.map(problem => [problem.code, problem.asset]),
    [["blocked", null]],
  );
  assert.match(problems[0]?.message ?? "", /Tap, click or press a key/);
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
