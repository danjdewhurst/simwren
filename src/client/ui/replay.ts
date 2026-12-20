import type { Snapshot } from "../../game.ts";

/**
 * Keep one player's snapshots by reference. Treat them as immutable. Use the
 * game's tick interval and a positive, finite duration (default 30 seconds).
 * Each window holds at most floor(durationMs / tickMs) + 1 snapshots.
 * Times for play and view must share one monotonic clock in milliseconds.
 */
export function createReplay<View>(tickMs: number, durationMs = 30_000) {
  if (!Number.isFinite(tickMs) || tickMs <= 0 || !Number.isFinite(durationMs) || durationMs <= 0)
    throw new RangeError("Replay needs a positive finite tick interval and duration in milliseconds.");

  type Frame = { tick: number; snapshot: Snapshot<View> & { epoch?: unknown } };
  const history: Frame[] = [];
  let clip: Frame[] | undefined;
  let position = 0;
  let clock: { start: number; offset: number; speed: 1 | 0.5 } | undefined;

  function first() {
    return (clip ?? history)[0]?.tick ?? 0;
  }

  function last() {
    return (clip ?? history).at(-1)?.tick ?? 0;
  }

  function tick() {
    return clip ? first() + Math.floor(position) : last();
  }

  function advance(nowMs: number) {
    if (!clock) return;
    const end = last() - first();
    position = Math.min(
      end,
      Math.max(position, clock.offset + ((nowMs - clock.start) * clock.speed) / tickMs),
    );
    if (position === end) clock = undefined;
  }

  function live() {
    clip = undefined;
    clock = undefined;
    position = 0;
  }

  function reset() {
    live();
    history.length = 0;
  }

  function seek(target: number) {
    if (!history.length || Number.isNaN(target)) return;
    clip ??= history.slice();
    clock = undefined;
    position = Math.max(first(), Math.min(last(), Math.floor(target))) - first();
  }

  return {
    /** Feed every live projection, even during replay. Missing ticks disable history. */
    receive(snapshot: Snapshot<View> & { epoch?: unknown }) {
      const { tick } = snapshot;
      if (tick === undefined || !Number.isSafeInteger(tick) || tick < 0) return reset();
      const previous = history.at(-1);
      if (previous) {
        const { slot, connected, chatRevision } = previous.snapshot;
        if (
          tick < previous.tick ||
          snapshot.epoch !== previous.snapshot.epoch ||
          slot !== snapshot.slot ||
          chatRevision !== snapshot.chatRevision ||
          connected.length !== snapshot.connected.length ||
          connected.some((value, i) => value !== snapshot.connected[i])
        )
          reset();
        else if (tick === previous.tick) history.pop();
      }
      history.push({ tick, snapshot });
      const cutoff = tick - Math.floor(durationMs / tickMs);
      while (history[0] && history[0].tick < cutoff) history.shift();
    },
    /** Clear both windows on any match or identity change, including reconnects. */
    reset,
    /** Freeze the available window and pause at a clamped absolute tick. */
    seek,
    /** Start at the first tick from live or the end. Otherwise resume or change speed. */
    play(nowMs: number, speed: 1 | 0.5) {
      if (first() === last()) return;
      if (!clip || tick() === last()) seek(first());
      advance(nowMs);
      if (tick() < last()) clock = { start: nowMs, offset: position, speed };
    },
    /** Hold the last sampled position, including any partial tick. */
    pause() {
      clock = undefined;
    },
    /** Release the frozen window. Display the caller's latest live snapshot. */
    live,
    /** Sample playback. Hold the previous frame across gaps and pause at the end. */
    view(nowMs: number): Snapshot<View> | undefined {
      if (!clip) return undefined;
      advance(nowMs);
      const current = tick();
      return clip.findLast(frame => frame.tick <= current)?.snapshot;
    },
    get active() {
      return !!clip;
    },
    get playing() {
      return !!clock;
    },
    /** Window bounds and playhead are absolute ticks, all zero before the first snapshot. */
    get first() {
      return first();
    },
    get last() {
      return last();
    },
    get tick() {
      return tick();
    },
  };
}
