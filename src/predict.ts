import type { Snapshot } from "./game.ts";

export interface PredictionOptions<View, Input> {
  /** The game's tick length in milliseconds. */
  readonly tickMs: number;
  /**
   * Advance this slot's view by one tick with its own new command, or null for none. Return a fresh view.
   * The command comes straight from the client: the room's accepts, normalizeInput and legal checks have not run.
   * Omit to turn prediction off.
   */
  readonly predict?: (view: View, slot: number, input: Input | null) => View;
  /**
   * Return a view between two views, for t from 0 to 1. They are one tick apart, or further apart with a
   * snapshot cadence or after a missed snapshot. Omit to turn interpolation off.
   */
  readonly blend?: (from: View, to: View, t: number) => View;
  /** Match the game's input policy. Defaults to "last". */
  readonly inputPolicy?: "first" | "last";
  /** The longest look ahead of the latest snapshot. Defaults to 1000 ms. */
  readonly maxAheadMs?: number;
  /** Delay only the predicted display, in game milliseconds (one tick equals tickMs). Never show an older tick than the latest snapshot. */
  readonly predictionDelayMs?: number;
}

export interface PredictionStats {
  /** Tick of the latest authoritative snapshot, or -1 before the first. */
  tick: number;
  /** Median time from a command to the first snapshot that handled it, over the last 16 handled commands. */
  responseMs: number | undefined;
  /** Ticks the display shows ahead of the latest snapshot. Interpolation shows negative values. */
  aheadTicks: number;
  /** Commands sent but not yet handled by the room. */
  pending: number;
}

interface Pending<Input> {
  sequence: number;
  input: Input;
  sentAt: number;
  sentTick: number;
  applyTick: number;
}

const samples = 16;
// The slope of the clock needs a long window. The offset uses only the latest arrivals,
// so it follows a longer network delay within about eight ticks.
const slopeSamples = 32;
const offsetSamples = 8;

/** The most unhandled commands to keep. */
const maxPending = 1024;

function sorted(values: readonly number[]) {
  return [...values].sort((a, b) => a - b);
}

function push<T>(values: T[], value: T, size = samples) {
  values.push(value);
  if (values.length > size) values.shift();
}

/**
 * Show a smooth local view between authoritative snapshots. The room still decides every result.
 * Call receive() with each snapshot, input() with each command that send() accepted, and view() once per frame.
 * Times come from one monotonic clock, such as performance.now().
 */
export function createPredictor<View, Input>(options: PredictionOptions<View, Input>) {
  const { tickMs, predict, blend, inputPolicy = "last", maxAheadMs = 1000 } = options;
  if (!Number.isFinite(tickMs) || tickMs <= 0)
    throw new RangeError("Use a positive tickMs for the predictor.");
  if (!Number.isFinite(maxAheadMs) || maxAheadMs < 0)
    throw new RangeError("Use a maxAheadMs of 0 or more for the predictor.");
  const delayMs = options.predictionDelayMs ?? 0;
  if (!Number.isFinite(delayMs) || delayMs < 0)
    throw new RangeError("Use a predictionDelayMs of 0 or more for the predictor.");
  // Without blending, the display shows whole ticks. The small margin absorbs the rounding of a tick such as 1000 / 30.
  const maxAhead = blend ? maxAheadMs / tickMs : Math.floor(maxAheadMs / tickMs + 1e-9);

  let latest: Snapshot<View> | undefined;
  let receivedAt = 0;
  let epoch: unknown;
  let sequence = 0;
  // True while the room does not step or may not step: a phase other than "playing", a repeated tick before the
  // match advanced, or a first frame at tick 0.
  let held = false;
  let history: { tick: number; state: View }[] = [];
  let arrivals: { tick: number; at: number; gap: number }[] = [];
  let leads: { low: number; high: number }[] = [];
  let responses: number[] = [];
  let pending: Pending<Input>[] = [];
  let chain: View[] = [];
  let shown = 0;
  // The latest tick that interpolation showed. A late snapshot lowers the estimates, so hold here until they catch up.
  let played = -Infinity;

  // The earliest arrivals have the least network delay. A line under them maps server ticks to local time.
  // Its slope follows a host clock that runs slow or fast, as a late interval timer does. A host with slow
  // storage can take several times tickMs for each tick. One stall also stretches the window, so follow a much
  // slower clock only while the latest arrivals are slow too.
  function clock() {
    let interval = tickMs;
    if (arrivals.length >= 8) {
      const half = arrivals.length >> 1;
      const lowest = (list: typeof arrivals) =>
        list.reduce((best, entry) =>
          entry.at - entry.tick * tickMs < best.at - best.tick * tickMs ? entry : best,
        );
      const first = lowest(arrivals.slice(0, half));
      const second = lowest(arrivals.slice(half));
      if (second.tick - first.tick >= 4) {
        const measured = (second.at - first.at) / (second.tick - first.tick);
        const [from, to] = [arrivals[arrivals.length - offsetSamples], arrivals[arrivals.length - 1]];
        const recent = from && to ? (to.at - from.at) / (to.tick - from.tick) : tickMs;
        interval = Math.min(Math.max(tickMs * 1.25, recent), Math.max(tickMs * 0.8, measured));
      }
    }
    const offset = Math.min(...arrivals.slice(-offsetSamples).map(entry => entry.at - entry.tick * interval));
    return { interval, offset };
  }
  function serverTick(now: number) {
    if (!latest || latest.tick === undefined) return -1;
    if (!arrivals.length) return latest.tick + (now - receivedAt) / tickMs;
    const { interval, offset } = clock();
    return Math.max(latest.tick, (now - offset) / interval);
  }
  // The usual ticks between snapshots: 1, or more with a snapshot cadence. The median ignores a missed snapshot.
  function spacing() {
    return sorted(arrivals.map(entry => entry.gap))[(arrivals.length - 1) >> 1] ?? 1;
  }
  // A command that reaches the room during tick T - 1 applies at tick T. When the snapshot at tick S handles it
  // and the snapshot before came at tick P, T lies from P + 1 to S. So each handled command bounds the delay
  // from its send to its arrival, in ticks, between P - sent and S - sent. One stall holds several commands
  // and spoils their bounds together, so drop the bounds far from the median. Ordinary jitter can exceed a
  // short tick, so keep everything within 100 ms. Take the middle of the typical bounds that are left. A rare
  // late arrival, such as a resend, moves only the outer samples.
  function lead() {
    if (leads.length < 2) return 0.5;
    const middle = (entry: (typeof leads)[number]) => (entry.low + entry.high) / 2;
    const median = sorted(leads.map(middle))[(leads.length - 1) >> 1] ?? 0;
    const usual = leads.filter(
      entry => Math.abs(middle(entry) - median) <= Math.max(entry.high - entry.low, 100 / tickMs),
    );
    const most = sorted(usual.map(entry => entry.high))[Math.floor(usual.length * 0.1)] ?? 0;
    const least = sorted(usual.map(entry => entry.low))[Math.ceil(usual.length * 0.9) - 1] ?? 0;
    return Math.max(0, (least + most) / 2);
  }
  // Interpolation waits for the next usual snapshot plus the usual lateness of one.
  function delay() {
    if (!arrivals.length) return 1;
    const { interval, offset } = clock();
    const late = sorted(arrivals.map(entry => (entry.at - entry.tick * interval - offset) / interval));
    return spacing() + Math.min(3, late[Math.floor((late.length - 1) * 0.9)] ?? 0);
  }

  // Prediction needs both counters. Without ack, the predictor cannot tell which commands the room handled.
  function predicting() {
    return !!predict && latest?.tick !== undefined && latest.ack !== undefined;
  }
  function inputAt(tick: number) {
    if (!latest || latest.tick === undefined) return null;
    const first = latest.tick + 1;
    const due = pending.filter(entry => Math.max(entry.applyTick, first) === tick);
    if (!due.length) return null;
    return (inputPolicy === "first" ? due[0] : due[due.length - 1])?.input ?? null;
  }
  function predicted(steps: number) {
    if (!latest || !predict) return latest?.state;
    if (!chain.length) chain = [latest.state];
    for (let index = chain.length; index <= steps; index++) {
      const previous = chain[index - 1] as View;
      chain.push(predict(previous, latest.slot, inputAt((latest.tick ?? 0) + index)));
    }
    return chain[steps];
  }

  function displayTick(now: number) {
    if (!latest || latest.tick === undefined) return 0;
    const tick = latest.tick;
    if (held) return tick;
    if (predicting())
      return Math.min(tick + maxAhead, Math.max(tick, serverTick(now) + lead() - delayMs / tickMs));
    if (blend) {
      const oldest = history[0]?.tick ?? tick;
      return Math.min(tick, Math.max(oldest, played, serverTick(now) - delay()));
    }
    return tick;
  }

  function view(now: number): View | undefined {
    if (!latest) return undefined;
    const predicts = predicting();
    if (latest.tick === undefined || (!predicts && !blend)) return latest.state;
    const at = displayTick(now);
    shown = at - latest.tick;
    if (predicts) {
      const whole = Math.floor(shown);
      const part = shown - whole;
      if (!blend) return predicted(Math.ceil(shown));
      const from = predicted(whole) as View;
      return part > 0 ? blend(from, predicted(whole + 1) as View, part) : from;
    }
    played = at;
    // Blend the nearest snapshots at or below and above the shown tick. A missed tick leaves a wider gap.
    let below: (typeof history)[number] | undefined;
    let above: (typeof history)[number] | undefined;
    for (const entry of history) {
      if (entry.tick <= at) below = entry;
      else {
        above = entry;
        break;
      }
    }
    if (!below) return history[0]?.state ?? latest.state;
    if (!above || !blend || at === below.tick) return below.state;
    return blend(below.state, above.state, (at - below.tick) / (above.tick - below.tick));
  }

  function reset() {
    latest = undefined;
    epoch = undefined;
    sequence = 0;
    held = false;
    history = [];
    arrivals = [];
    leads = [];
    responses = [];
    pending = [];
    chain = [];
    shown = 0;
    played = -Infinity;
  }

  function sameRoster(a: readonly boolean[], b: readonly boolean[]) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }

  return {
    /**
     * Store an authoritative snapshot. Frames arrive in order on one connection, so an earlier tick starts a new
     * match. A new epoch, slot or roster also clears every prediction. Return true for each of these and for the
     * first snapshot, because the view then starts again and a game should not smooth its way there.
     */
    receive(snapshot: Snapshot<View> & { epoch?: unknown; phase?: unknown }, now: number): boolean {
      const frameEpoch = "epoch" in snapshot ? snapshot.epoch : undefined;
      const { tick, ack } = snapshot;
      if (
        latest &&
        !(
          latest.slot === snapshot.slot &&
          frameEpoch === epoch &&
          sameRoster(latest.connected, snapshot.connected) &&
          latest.tick !== undefined &&
          tick !== undefined &&
          tick >= latest.tick
        )
      )
        reset();
      const started = !latest;
      const previous = latest?.tick;
      latest = snapshot;
      receivedAt = now;
      epoch = frameEpoch;
      chain = [];
      if (tick === undefined) {
        held = true;
        history = [];
        pending = [];
        return started;
      }
      const phase = "phase" in snapshot ? snapshot.phase : undefined;
      // A match that starts at tick 0 may wait for players: a waiting single room repeats tick 0 with no phase.
      // A room that starts to wait later changes the roster, which clears the arrivals. Without that change, a
      // repeated tick only shows that the connection is alive between two distant snapshots.
      held =
        (previous === undefined && tick === 0) ||
        (phase !== undefined && phase !== "playing") ||
        (tick === previous && (held || !arrivals.length));
      if (tick !== previous) {
        if (previous !== undefined) push(arrivals, { tick, at: now, gap: tick - previous }, slopeSamples);
        // Keep a snapshot at or before the oldest tick that interpolation can show.
        const kept = Math.max(8, 2 * spacing() + 3);
        history = history.filter(entry => entry.tick >= tick - kept);
      } else history = history.filter(entry => entry.tick < tick);
      history.push({ tick, state: snapshot.state });
      if (ack === undefined) {
        pending = [];
        return started;
      }
      sequence = Math.max(sequence, ack);
      // After a missed snapshot, the handling tick is too uncertain. Learn only across the usual gap or less.
      // One or two gaps cannot tell a cadence from missed snapshots, so learn across one tick only until the third.
      const usual = arrivals.length < 3 ? 1 : spacing();
      const after =
        previous !== undefined && previous < tick && tick - previous <= usual ? previous : undefined;
      pending = pending.filter(entry => {
        if (entry.sequence > ack) return true;
        push(responses, now - entry.sentAt);
        if (after !== undefined) push(leads, { low: after - entry.sentTick, high: tick - entry.sentTick });
        return false;
      });
      return started;
    },
    /** Record a command that send() accepted, with the sequence that send() returned. */
    input(sent: number | false, input: Input, now: number) {
      if (sent === false || !latest || latest.tick === undefined || latest.ack === undefined) return;
      if (!Number.isSafeInteger(sent) || sent <= sequence) return;
      sequence = sent;
      const sentTick = serverTick(now);
      const applyTick = Math.max(latest.tick + 1, Math.ceil(sentTick + lead()));
      // Keep commands until the room handles them. The bound only guards against a room that never does.
      push(pending, { sequence: sent, input, sentAt: now, sentTick, applyTick }, maxPending);
      chain = [];
    },
    /** The view to draw now. Undefined before the first snapshot. */
    view,
    /** The latest authoritative snapshot. */
    get latest() {
      return latest;
    },
    stats(): PredictionStats {
      const order = sorted(responses);
      return {
        tick: latest?.tick ?? -1,
        responseMs: order[(order.length - 1) >> 1],
        aheadTicks: shown,
        pending: pending.length,
      };
    },
    /** Forget the match, for example after leaving a room. Snapshots from a new match or epoch also reset. */
    reset,
  };
}
