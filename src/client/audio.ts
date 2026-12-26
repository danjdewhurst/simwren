import type { Assets } from "./assets.ts";

/** A volume channel. Music loops one track at a time. Effects play once and can overlap. */
export type AudioChannel = "music" | "effects";

/**
 * `locked` until a user gesture lets the browser play sound, then `running`. A browser or device can lock
 * audio again, for example when the tab goes to the background. `unavailable` means the browser has no
 * Web Audio or closed the audio context. `closed` follows `close()`.
 */
export type AudioStatus = "locked" | "running" | "unavailable" | "closed";

/**
 * A reason that sound does not play. The game continues without it. `blocked` means the browser did not
 * allow playback. Call `unlock()` again from the next input event. `unavailable` means a clip or Web Audio
 * itself failed. `asset` names the clip, or is null.
 */
export interface AudioProblem {
  code: "blocked" | "unavailable";
  asset: string | null;
  message: string;
  cause?: unknown;
}

export interface AudioOptions {
  /** Use your own context. `close()` then leaves it open. By default the module creates one. */
  context?: AudioContext;
  /** Initial music volume from 0 to 1. Default 1. */
  music?: number;
  /** Initial effect volume from 0 to 1. Default 1. */
  effects?: number;
  /** Start muted. Default false. */
  muted?: boolean;
  /** Called for each problem. Show a short hint. An error that it throws goes to `reportError()`. */
  onproblem?: (problem: AudioProblem) => void;
  /** Called after the status, the playing track, the mute state or a volume changes. Errors go to `reportError()`. */
  onchange?: () => void;
}

/** Play declared audio assets in the browser. Keep playback outside game rules, state and inputs. */
export interface GameAudio {
  readonly status: AudioStatus;
  /** The music track that the game asked for, or null. It starts when the status becomes running. */
  readonly track: string | null;
  /** The music track that plays now, or null. */
  readonly playing: string | null;
  readonly muted: boolean;
  /**
   * Ask the browser to play sound. Call it from an input event handler. Resolves true when audio runs.
   * Otherwise it reports `blocked` after at most 250 ms and resolves false. The browser can still start
   * audio later. The requested track then starts by itself. Unlock also loads a failed track again.
   */
  unlock(): Promise<boolean>;
  /**
   * Loop the named track and stop the previous one. A call with the requested name never restarts the track
   * and never loads a failed track again. A different name or `unlock()` loads it again. Null stops the
   * music. Resolves true when the track plays. While audio is locked, the request waits until audio runs.
   */
  music(name: string | null): Promise<boolean>;
  /** Play the named clip once. Resolves false without sound while audio is locked or the clip fails. */
  effect(name: string): Promise<boolean>;
  /** The volume of a channel from 0 to 1. */
  volume(channel: AudioChannel): number;
  /**
   * Set a channel volume. Values below 0 become 0 and values above 1 become 1. Returns the value used.
   * After `close()` it changes nothing and returns the current value.
   */
  setVolume(channel: AudioChannel, value: number): number;
  /** Silence both channels. The music keeps its position, so unmute continues it. Does nothing after `close()`. */
  mute(muted: boolean): void;
  /** Stop all effects that play or load now. Call it when a scene ends. */
  stopEffects(): void;
  /** Stop all sound and disconnect. It closes the context that the module created. Later calls do nothing. */
  close(): Promise<void>;
}

const channels: readonly AudioChannel[] = ["music", "effects"];
// Chromium keeps a blocked resume() pending, so wait only briefly for it.
const resumeWait = 250;
// bindSound() closes a context that starts too late, so give a slow device, such as a wireless headset, more time.
const startWait = 2000;
// Gain changes approach their target with this time constant in seconds, so they do not click.
const smoothing = 0.015;
// A replaced track fades out for this many seconds before it stops.
const fadeOut = 0.1;

function level(name: string, value: unknown) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new RangeError(`Use a number from 0 to 1 for the ${name} volume.`);
  }
  return Math.min(1, Math.max(0, value));
}

function channel(name: unknown): AudioChannel {
  if (!channels.includes(name as AudioChannel)) {
    throw new RangeError(`Use "music" or "effects" as the audio channel, not ${JSON.stringify(name)}.`);
  }
  return name as AudioChannel;
}

function stopSource(source: AudioBufferSourceNode) {
  try {
    source.stop();
  } catch {
    // A source that never started or already stopped needs no stop.
  }
  source.disconnect();
}

// A callback error must not stop playback or leave a load pending. Report it like an uncaught error.
function guard(run: () => void) {
  try {
    run();
  } catch (error) {
    if (typeof reportError === "function") reportError(error);
    else console.error(error);
  }
}

/** Wait up to `wait` ms for the context to run. Resolves with the error of a refused start. Check the state after it. */
async function resume(context: AudioContext, wait: number) {
  let cause: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resumed = context.resume().catch((error: unknown) => {
    cause = error;
  });
  await Promise.race([resumed, new Promise(resolve => (timer = setTimeout(resolve, wait)))]);
  clearTimeout(timer);
  return cause;
}

interface Track {
  node: AudioBufferSourceNode;
  gain: GainNode;
}

/**
 * Create music and effect channels for clips from `openAssets()`. Create it once per page. Browsers block
 * sound until a user gesture, so call `unlock()` from your input handlers while `status` is not
 * `running`. The game stays playable while audio is locked or a clip fails to load.
 */
export function createAudio(assets: Pick<Assets, "audio">, options: AudioOptions = {}): GameAudio {
  const volumes: Record<AudioChannel, number> = {
    music: level("music", options.music ?? 1),
    effects: level("effects", options.effects ?? 1),
  };
  let muted = options.muted === true;
  let closed = false;
  let track: string | null = null;
  let playing: string | null = null;
  let current: Track | null = null;
  // Tracks that fade out after a scene change. Close stops them at once.
  const fading = new Set<Track>();
  // Each music request gets a number. A load that finishes after a newer request never starts.
  let request = 0;
  let pending: { name: string; promise: Promise<boolean> } | null = null;
  // The track whose last load failed. Only unlock() or a different name loads it again.
  let failed: string | null = null;
  // stopEffects() starts a new round. A clip that finishes loading in an earlier round never plays.
  let round = 0;
  const effects = new Set<AudioBufferSourceNode>();
  let lost = false;

  const report = (problem: AudioProblem) => guard(() => options.onproblem?.(problem));
  const changed = () => guard(() => options.onchange?.());

  let context: AudioContext | null = options.context ?? null;
  const owned = !context;
  if (!context) {
    try {
      context = new AudioContext();
    } catch (cause) {
      report({
        code: "unavailable",
        asset: null,
        message: "This browser cannot play Web Audio. The game continues without sound.",
        cause,
      });
    }
  }
  let gains: { master: GainNode; music: GainNode; effects: GainNode } | null = null;
  if (context) {
    const master = context.createGain();
    const music = context.createGain();
    const effects = context.createGain();
    master.gain.value = muted ? 0 : 1;
    music.gain.value = volumes.music;
    effects.gain.value = volumes.effects;
    music.connect(master);
    effects.connect(master);
    master.connect(context.destination);
    gains = { master, music, effects };
  }

  const running = () => !closed && context?.state === "running";
  const gone = () => context?.state === "closed";
  const status = (): AudioStatus => {
    if (closed) return "closed";
    if (!context || gone()) return "unavailable";
    return context.state === "running" ? "running" : "locked";
  };

  // Report once when the browser or other code closes the context. It never runs again, so release
  // every track. The caller reports the change.
  function closedOutside() {
    if (lost || closed || !gone()) return false;
    lost = true;
    stopMusic(false);
    for (const sound of [...fading]) release(sound);
    report({
      code: "unavailable",
      asset: null,
      message: "The browser closed the audio output. The game continues without sound.",
    });
    return true;
  }

  function failure(name: string, cause: unknown): AudioProblem {
    return {
      code: "unavailable",
      asset: name,
      message: `Cannot play audio "${name}". The game continues without it. ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      cause,
    };
  }

  function glide(param: AudioParam, value: number) {
    const now = (context as AudioContext).currentTime;
    param.cancelScheduledValues(now);
    param.setTargetAtTime(value, now, smoothing);
  }

  function release(sound: Track) {
    fading.delete(sound);
    stopSource(sound.node);
    sound.gain.disconnect();
  }

  // Stop the playing track. It does not call onchange, so a callback never sees a half-changed state.
  function stopMusic(fade: boolean) {
    request++;
    pending = null;
    const sound = current;
    current = null;
    if (sound && fade && running() && context) {
      // Fade the old track out, then stop it. The new track can start at once.
      fading.add(sound);
      glide(sound.gain.gain, 0);
      sound.node.addEventListener("ended", () => release(sound));
      try {
        sound.node.stop(context.currentTime + fadeOut);
      } catch {
        release(sound);
      }
    } else if (sound) release(sound);
    playing = null;
  }

  // Start the requested track unless it plays, loads or failed.
  function startTrack(): Promise<boolean> {
    const name = track;
    if (name === null || !running() || !context || !gains) return Promise.resolve(false);
    if (playing === name) return Promise.resolve(true);
    if (pending?.name === name) return pending.promise;
    if (failed === name) return Promise.resolve(false);
    const id = request;
    const target = context;
    const output = gains.music;
    const load = { name, promise: Promise.resolve(false) };
    pending = load;
    const fresh = () => id === request && !closed;
    load.promise = (async () => {
      try {
        let clip: AudioBuffer;
        try {
          clip = await assets.audio(name, target);
        } catch (cause) {
          if (fresh()) {
            failed = name;
            report(failure(name, cause));
          }
          return false;
        }
        // The context can lock again while the clip loads. The track starts when it runs again.
        if (!fresh() || target.state !== "running") return false;
        const gain = target.createGain();
        gain.connect(output);
        const node = target.createBufferSource();
        node.buffer = clip;
        node.loop = true;
        node.connect(gain);
        node.start();
        // Never leave a track playing that close() cannot reach.
        if (current) release(current);
        current = { node, gain };
        playing = name;
        changed();
        return true;
      } finally {
        if (pending === load) pending = null;
      }
    })();
    return load.promise;
  }

  const onstate = () => {
    if (closed) return;
    if (closedOutside()) return changed();
    if (running()) void startTrack();
    changed();
  };
  context?.addEventListener("statechange", onstate);
  closedOutside();

  const audio: GameAudio = {
    get status() {
      return status();
    },
    get track() {
      return track;
    },
    get playing() {
      return playing;
    },
    get muted() {
      return muted;
    },
    async unlock() {
      if (closed || !context) return false;
      // A gesture is a request to try again, also for a track that failed.
      failed = null;
      if (gone()) {
        if (closedOutside()) changed();
        return false;
      }
      if (context.state !== "running") await resume(context, resumeWait);
      if (closed) return false;
      if (gone()) {
        if (closedOutside()) changed();
        return false;
      }
      if (context.state !== "running") {
        report({
          code: "blocked",
          asset: null,
          message: "The browser blocked sound. Use a game control to turn sound on.",
        });
        return false;
      }
      void startTrack();
      return true;
    },
    music(name) {
      if (name !== null && typeof name !== "string") {
        return Promise.reject(new TypeError("Pass an audio asset name or null to music()."));
      }
      if (closed) return Promise.resolve(false);
      if (name !== track) {
        // Change the request first and report it once, so an onchange callback can ask for music again.
        track = name;
        failed = null;
        stopMusic(true);
        changed();
      }
      return startTrack();
    },
    async effect(name) {
      if (typeof name !== "string") throw new TypeError("Pass an audio asset name to effect().");
      if (!running() || !context || !gains) return false;
      const target = context;
      const output = gains.effects;
      const started = round;
      const fresh = () => started === round && !closed;
      let clip: AudioBuffer;
      try {
        clip = await assets.audio(name, target);
      } catch (cause) {
        if (fresh()) report(failure(name, cause));
        return false;
      }
      if (!fresh() || target.state !== "running") return false;
      const node = target.createBufferSource();
      node.buffer = clip;
      node.connect(output);
      node.addEventListener("ended", () => {
        effects.delete(node);
        node.disconnect();
      });
      effects.add(node);
      node.start();
      return true;
    },
    volume(name) {
      return volumes[channel(name)];
    },
    setVolume(name, value) {
      const key = channel(name);
      const next = level(key, value);
      if (closed) return volumes[key];
      volumes[key] = next;
      if (gains) glide(gains[key].gain, next);
      changed();
      return next;
    },
    mute(value) {
      if (closed) return;
      muted = value === true;
      if (gains) glide(gains.master.gain, muted ? 0 : 1);
      changed();
    },
    stopEffects() {
      round++;
      for (const node of effects) stopSource(node);
      effects.clear();
    },
    async close() {
      if (closed) return;
      audio.stopEffects();
      stopMusic(false);
      for (const sound of [...fading]) release(sound);
      closed = true;
      track = null;
      failed = null;
      context?.removeEventListener("statechange", onstate);
      if (gains) for (const node of Object.values(gains)) node.disconnect();
      changed();
      if (owned && context && !gone()) await context.close().catch(() => undefined);
    },
  };
  return Object.freeze(audio);
}

// Linear attack in seconds. It prevents a click at the start of a tone.
const attack = 0.012;
// An exponential ramp cannot reach 0. This gain is inaudible.
const silence = 0.0001;

function between(name: string, value: unknown, min: number, max: number, unit: string) {
  if (typeof value !== "number" || !(value >= min && value <= max)) {
    throw new RangeError(`Use a number from ${min} to ${max} ${unit} for the tone's ${name}.`);
  }
}

/**
 * Play one short sine tone without an audio file. It rises for 12 ms, or half its length if that is shorter,
 * then fades out. Its nodes disconnect when it ends. While the context is not running it does nothing, so
 * a late effect never plays after unlock. The caller owns the context, mute and volume. The volumes and
 * mute of `createAudio()` do not apply. Invalid values throw `RangeError`, also while audio is locked.
 */
export function tone(
  output: AudioNode,
  options: {
    /** Start frequency from 20 to 20000 Hz. */
    from: number;
    /** End frequency from 20 to 20000 Hz. The pitch glides to it. Default `from`. */
    to?: number;
    /** Length from 0.02 to 10 seconds. Default 0.2. */
    seconds?: number;
    /** Peak gain from 0.001 to 1. Default 0.1. */
    volume?: number;
    /** Start time on the clock of the context, in seconds. Default now. A past time cuts off the start. */
    at?: number;
  },
): void {
  const { context } = output;
  const { from, to = from, seconds = 0.2, volume = 0.1, at = context.currentTime } = options;
  between("from", from, 20, 20000, "Hz");
  between("to", to, 20, 20000, "Hz");
  between("seconds", seconds, 0.02, 10, "seconds");
  // The peak stays above the end of the fade, so a quiet tone cannot rise.
  between("volume", volume, 0.001, 1, "of gain");
  if (!Number.isFinite(at) || at < 0) {
    throw new RangeError("Use a finite time of 0 or more for the tone's at.");
  }
  if (context.state !== "running") return;
  const end = at + seconds;
  const oscillator = context.createOscillator();
  const envelope = context.createGain();
  oscillator.frequency.setValueAtTime(from, at);
  oscillator.frequency.exponentialRampToValueAtTime(to, end);
  envelope.gain.setValueAtTime(0, at);
  envelope.gain.linearRampToValueAtTime(volume, at + Math.min(attack, seconds / 2));
  envelope.gain.exponentialRampToValueAtTime(silence, end);
  oscillator.connect(envelope);
  envelope.connect(output);
  oscillator.addEventListener("ended", () => {
    oscillator.disconnect();
    envelope.disconnect();
  });
  oscillator.start(at);
  oscillator.stop(end);
}

/**
 * Make a button turn sound on and off for a game that plays tones or its own nodes. Sound starts off, also
 * after a reload, because a browser needs a user action first. It goes off when the page is hidden by
 * navigation. It also goes off with a `blocked` problem when the browser stops it, for example for a call,
 * and does not start it again within 2 seconds while the player sees the page. It stays on after a
 * disconnect unless the game calls `off()`. The helper sets only `aria-pressed`, so write the button text
 * in `onchange` and `onproblem`.
 */
export function bindSound(
  button: HTMLButtonElement,
  options: {
    /**
     * Called with the new `output` after sound goes on, and with null after it goes off. Each start has a new
     * context, so build your nodes here and keep none from an earlier output. Errors go to `reportError()`.
     */
    onchange?: (output: AudioNode | null) => void;
    /**
     * Called once for a click that cannot start sound within 2 seconds, and when the browser stops sound
     * that was on and it does not start again. Errors go to `reportError()`.
     */
    onproblem?: (problem: AudioProblem) => void;
  } = {},
): {
  /** The node to connect to while sound is on, or null. */
  readonly output: AudioNode | null;
  /** Play a tone with the options of `tone()`. Does nothing while sound is off. */
  tone(options: Parameters<typeof tone>[1]): void;
  /** Turn sound off, also while it starts. */
  off(): void;
  /** Turn sound off and remove the listeners. */
  unbind(): void;
} {
  const controller = new AbortController();
  const { signal } = controller;
  const doc = button.ownerDocument;
  // The context that runs or starts now. Each start replaces it, so an older start has no effect.
  let context: AudioContext | null = null;
  let output: AudioNode | null = null;
  // The wait for sound that the browser stopped. Each change of the context or the page starts it again.
  let limit: ReturnType<typeof setTimeout> | undefined;

  function off() {
    clearTimeout(limit);
    const wasOn = output !== null;
    output = null;
    button.setAttribute("aria-pressed", "false");
    void context?.close().catch(() => undefined);
    context = null;
    if (wasOn) guard(() => options.onchange?.(null));
  }

  function fail(code: AudioProblem["code"], message: string, cause: unknown) {
    off();
    guard(() => options.onproblem?.({ code, asset: null, message, cause }));
  }

  // A call, another app or a screen lock can stop a context that runs. Ask for it again while the player
  // sees the page. If it stays silent, turn sound off, so the button is honest and one click starts it.
  function recover() {
    clearTimeout(limit);
    if (!context || !output || context.state === "running" || doc.visibilityState === "hidden") return;
    let cause: unknown;
    context.resume().catch((error: unknown) => {
      cause = error;
    });
    limit = setTimeout(
      () => fail("blocked", "The browser stopped sound. Select the sound button to try again.", cause),
      startWait,
    );
  }

  async function on() {
    // Drop a start that still waits.
    off();
    let next: AudioContext;
    try {
      next = new AudioContext();
    } catch (cause) {
      fail("unavailable", "This browser cannot play Web Audio. The game continues without sound.", cause);
      return;
    }
    context = next;
    next.addEventListener("statechange", recover, { signal });
    const cause = await resume(next, startWait);
    if (context !== next) return;
    if (next.state !== "running") {
      fail("blocked", "The browser did not start sound. Select the sound button to try again.", cause);
      return;
    }
    const gain = next.createGain();
    gain.connect(next.destination);
    output = gain;
    button.setAttribute("aria-pressed", "true");
    guard(() => options.onchange?.(gain));
  }

  button.setAttribute("aria-pressed", "false");
  // While the browser keeps sound silent, a click starts it again.
  button.addEventListener("click", () => (output?.context.state === "running" ? off() : void on()), {
    signal,
  });
  doc.addEventListener("visibilitychange", recover, { signal });
  doc.defaultView?.addEventListener("pagehide", off, { signal });
  return {
    get output() {
      return output;
    },
    tone(settings) {
      if (output) tone(output, settings);
    },
    off,
    unbind() {
      controller.abort();
      off();
    },
  };
}
