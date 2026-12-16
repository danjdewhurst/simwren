import type { Assets } from "./assets.ts";

/** A volume channel. Music loops one track at a time. Effects play once and can overlap. */
export type AudioChannel = "music" | "effects";

/**
 * `locked` until a user gesture lets the browser play sound, then `running`. A browser or device can lock
 * audio again, for example when the tab goes to the background. `unavailable` means the browser has no
 * Web Audio. `closed` follows `close()`.
 */
export type AudioStatus = "locked" | "running" | "unavailable" | "closed";

/**
 * A reason that sound does not play. The game continues without it. `blocked` means the browser did not
 * allow playback. Call `unlock()` again from the next tap, click or key press. `unavailable` means a clip
 * or Web Audio itself failed. `asset` names the clip, or is null.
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
  /** Called for each problem. Show a hint such as "Tap to enable sound". */
  onproblem?: (problem: AudioProblem) => void;
  /** Called after the status, the playing track, the mute state or a volume changes. */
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
   * Ask the browser to play sound. Call it from a tap, click or key press handler. Resolves true when audio
   * runs. It also starts the requested track and retries a track that failed to load.
   */
  unlock(): Promise<boolean>;
  /**
   * Loop the named track and stop the previous one. Repeat calls with the playing name do nothing, so the
   * track never plays twice. Null stops the music. Resolves true when the track plays. A locked context
   * keeps the request until it runs. A failed load reports a problem and retries at the next call or unlock.
   */
  music(name: string | null): Promise<boolean>;
  /** Play the named clip once. Resolves false without sound while audio is locked or the clip fails. */
  effect(name: string): Promise<boolean>;
  /** The volume of a channel from 0 to 1. */
  volume(channel: AudioChannel): number;
  /** Set a channel volume. Values below 0 become 0 and values above 1 become 1. Returns the value used. */
  setVolume(channel: AudioChannel, value: number): number;
  /** Silence both channels. The music keeps its position, so unmute continues it. */
  mute(muted: boolean): void;
  /** Stop all effects that play now. Call it when a scene ends. */
  stopEffects(): void;
  /** Stop all sound and disconnect. It closes the context that the module created. Later calls do nothing. */
  close(): Promise<void>;
}

const channels: readonly AudioChannel[] = ["music", "effects"];
// Chromium keeps a blocked resume() pending, so wait only briefly for it.
const resumeWait = 250;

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

/**
 * Create music and effect channels for clips from `openAssets()`. Create it once per page. Browsers block
 * sound until a user gesture, so call `unlock()` from your input handlers. The game stays playable while
 * audio is locked or a clip fails to load.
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
  let source: AudioBufferSourceNode | null = null;
  // Each music request gets a number. A load that finishes after a newer request never starts.
  let request = 0;
  let pending: { name: string; promise: Promise<boolean> } | null = null;
  const effects = new Set<AudioBufferSourceNode>();

  const report = (problem: AudioProblem) => options.onproblem?.(problem);
  const changed = () => options.onchange?.();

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
  const status = (): AudioStatus => {
    if (closed) return "closed";
    if (!context) return "unavailable";
    return context.state === "running" ? "running" : "locked";
  };

  async function buffer(name: string) {
    try {
      return await assets.audio(name, context as AudioContext);
    } catch (cause) {
      report({
        code: "unavailable",
        asset: name,
        message: `Cannot play audio "${name}". The game continues without it. ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
        cause,
      });
      return null;
    }
  }

  function stopMusic() {
    request++;
    pending = null;
    if (source) stopSource(source);
    source = null;
    if (playing !== null) {
      playing = null;
      changed();
    }
  }

  // Start the requested track unless it plays or loads now.
  function startTrack(): Promise<boolean> {
    const name = track;
    if (name === null || !running() || !context || !gains) return Promise.resolve(false);
    if (playing === name) return Promise.resolve(true);
    if (pending?.name === name) return pending.promise;
    const id = request;
    const target = context;
    const output = gains.music;
    const load = { name, promise: Promise.resolve(false) };
    load.promise = (async () => {
      const clip = await buffer(name);
      if (id !== request || closed) return false;
      if (pending === load) pending = null;
      if (!clip) return false;
      // The context can lock again while the clip loads. Unlock starts the track later.
      if (target.state !== "running") return false;
      const node = target.createBufferSource();
      node.buffer = clip;
      node.loop = true;
      node.connect(output);
      node.start();
      source = node;
      playing = name;
      changed();
      return true;
    })();
    pending = load;
    return load.promise;
  }

  const onstate = () => {
    if (closed) return;
    if (running()) void startTrack();
    changed();
  };
  context?.addEventListener("statechange", onstate);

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
      if (context.state !== "running") {
        const resumed = context.resume().catch(() => undefined);
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([resumed, new Promise(resolve => (timer = setTimeout(resolve, resumeWait)))]);
        clearTimeout(timer);
      }
      if (closed) return false;
      if (context.state !== "running") {
        report({
          code: "blocked",
          asset: null,
          message: "The browser blocked sound. Tap, click or press a key to enable it.",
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
        stopMusic();
        track = name;
        changed();
      }
      return startTrack();
    },
    async effect(name) {
      if (typeof name !== "string") throw new TypeError("Pass an audio asset name to effect().");
      if (!running() || !context || !gains) return false;
      const target = context;
      const output = gains.effects;
      const clip = await buffer(name);
      if (!clip || closed || target.state !== "running") return false;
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
      volumes[key] = next;
      if (gains) gains[key].gain.value = next;
      changed();
      return next;
    },
    mute(value) {
      muted = value === true;
      if (gains) gains.master.gain.value = muted ? 0 : 1;
      changed();
    },
    stopEffects() {
      for (const node of effects) stopSource(node);
      effects.clear();
    },
    async close() {
      if (closed) return;
      audio.stopEffects();
      stopMusic();
      closed = true;
      track = null;
      context?.removeEventListener("statechange", onstate);
      if (gains) for (const node of Object.values(gains)) node.disconnect();
      changed();
      if (owned && context) await context.close().catch(() => undefined);
    },
  };
  return Object.freeze(audio);
}
