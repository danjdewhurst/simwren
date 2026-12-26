// Pure logic for the dev overlay, the replay debugger and the dev host. No DOM and no Node APIs,
// so the browser loads it from the dev host and Node tests import it directly.
import { fieldPath } from "../testing/trace.ts";

export type Build = {
  ok: boolean;
  code?: string;
  reason?: string;
  nextStep?: string;
  file?: string;
  line?: number;
  column?: number;
  message?: string;
  /** The text of the line in a page error. */
  source?: string;
};

export type Simulation = {
  steps: number;
  sampled: number;
  lastMs: number;
  meanMs: number;
  maxMs: number;
  publishMeanMs: number;
  intervalMs: number;
  slowest: { tick: number; ms: number }[];
  /** The players with a snapshot in the last 5 seconds. Absent for a host that does not report its snapshots. */
  traffic?: Traffic[];
};

/** The snapshots of one player, as JSON text before any compression. */
export interface Traffic {
  slot: number;
  /** The size of the latest snapshot. */
  snapshotBytes: number;
  /** The mean over the last 5 seconds, or since the roster changed. */
  bytesPerSecond: number;
}

export type DevStatus = {
  ok: true;
  /** A new value on each start of `simwren dev`. */
  boot: string;
  /** The build that the room runs. It increases after each successful reload. */
  generation: number;
  /** The number of builds started, including the first one. */
  attempt: number;
  building: boolean;
  /** Project-relative files that started the current or last attempt. */
  changed: string[];
  watching: boolean;
  watch: Build;
  build: Build;
  /** The room of the current generation. It fails when a game callback or other project code throws. */
  room: Build;
  /** The first error that a page reported for this build. */
  client?: Build;
  simulation: Simulation;
  /** The delay of `--lag` and `--jitter` in each direction, in milliseconds. */
  lag?: number;
  jitter?: number;
  /** True with `--keep-match`, if the room can keep its match. */
  keepMatch?: true;
  /** What the last reload did to the match, with `--keep-match`. */
  match?: { kept: true; tick: number } | { kept: false; reason: string; message?: string };
  /** The number of seats in the room. Absent for a custom host that does not report it. */
  slots?: number;
};

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

export interface Step {
  tick: number;
  ms: number;
  publishMs: number;
  at: number;
  /** True when the room paused or skipped ticks before this step. */
  gap?: boolean;
}

/**
 * Summarise room steps. The tick interval uses only neighbouring ticks without a pause between them,
 * so an empty room or a new match does not raise the mean.
 */
export function stepSummary(steps: readonly Step[], total: number): Simulation {
  const times = steps.map(step => step.ms);
  const intervals: number[] = [];
  for (let index = 1; index < steps.length; index++) {
    const step = steps[index] as Step;
    const previous = steps[index - 1] as Step;
    if (!step.gap && step.tick === previous.tick + 1) intervals.push(step.at - previous.at);
  }
  const slowest = [...steps]
    .sort((a, b) => b.ms - a.ms || a.tick - b.tick)
    .slice(0, 5)
    .map(({ tick, ms }) => ({ tick, ms: round(ms) }));
  return {
    steps: total,
    sampled: steps.length,
    lastMs: round(steps.at(-1)?.ms ?? 0),
    meanMs: round(times.length ? sum(times) / times.length : 0),
    maxMs: round(Math.max(0, ...times)),
    publishMeanMs: round(steps.length ? sum(steps.map(step => step.publishMs)) / steps.length : 0),
    intervalMs: round(intervals.length ? sum(intervals) / intervals.length : 0),
    slowest,
  };
}

const trafficMs = 5000;
/** Warn above 1 Mbit/s for one player. */
export const heavyTraffic = 125_000;

/** Measure the snapshots that each player gets. All times are in milliseconds. */
export function trafficMeter() {
  const players = new Map<number, { since: number; sent: { at: number; bytes: number }[] }>();
  function recent(sent: { at: number; bytes: number }[], now: number) {
    while (sent[0] && sent[0].at <= now - trafficMs) sent.shift();
    return sent;
  }
  return {
    sent(slot: number, bytes: number, at: number) {
      const player = players.get(slot) ?? { since: at, sent: [] };
      players.set(slot, player);
      recent(player.sent, at).push({ at, bytes });
    },
    reset() {
      players.clear();
    },
    summary(now: number): Traffic[] {
      return [...players]
        .sort(([a], [b]) => a - b)
        .flatMap(([slot, { since, sent }]) => {
          const last = recent(sent, now).at(-1);
          if (!last) return [];
          // The first moment has too few snapshots for a rate, so divide by one second at least.
          const seconds = Math.min(trafficMs, Math.max(1000, now - since)) / 1000;
          const bytesPerSecond = Math.round(sum(sent.map(({ bytes }) => bytes)) / seconds);
          return [{ slot, snapshotBytes: last.bytes, bytesPerSecond }];
        });
    },
  };
}

/** A size in units of 1000 bytes, or in bytes below that. */
export function formatBytes(value: number) {
  if (value < 1000) return `${value} B`;
  return `${(value / 1000).toFixed(value < 99_950 ? 1 : 0)} KB`;
}

/** The rows of the network panel, and a warning about the player with the highest rate. */
export function trafficText(traffic: readonly Traffic[] | undefined) {
  const rows = (traffic ?? []).map(({ slot, snapshotBytes, bytesPerSecond }) => [
    `Player ${slot + 1}`,
    `${formatBytes(snapshotBytes)} · ${formatBytes(bytesPerSecond)}/s`,
  ]);
  const empty = traffic
    ? "No snapshots in the last 5 seconds."
    : "No data. The host of this project does not report its snapshots.";
  const [most] = [...(traffic ?? [])].sort((a, b) => b.bytesPerSecond - a.bytesPerSecond);
  const heavy =
    most && most.bytesPerSecond > heavyTraffic
      ? `Player ${most.slot + 1} gets ${formatBytes(most.bytesPerSecond)}/s, about ${((most.bytesPerSecond * 8) / 1e6).toFixed(1)} Mbit/s. Send less state, or send it less often with a `
      : "";
  return {
    rows,
    note: rows.length ? "Latest snapshot and mean rate, as JSON before compression." : empty,
    heavy,
  };
}

/** Treat a frame over 50 ms as slow, like the browser's long animation frame threshold. */
export const slowFrameMs = 50;
/** All frame numbers use the same window of recent frames. */
export const frameWindow = 240;
/** Page load and the first paints are slow in every game. Ignore them. */
export const warmupMs = 1000;

/** Measure the gaps between animation frames in one tab. */
export function frameMeter(start: number) {
  let samples: { ms: number; source: string }[] = [];
  let since = start;
  return {
    /** Add the gap that ends at `at`. A gap of a second or more is a background pause. */
    frame(gap: number, at: number) {
      if (at - since < warmupMs || gap >= 1000 || gap < 0) return;
      samples.push({ ms: gap, source: "" });
      if (samples.length > frameWindow) samples.shift();
    },
    /** Name the script of a recent long frame. The browser reports it after the frame ends. */
    longFrame(duration: number, source: string) {
      let best: { ms: number; source: string } | undefined;
      for (const sample of samples.slice(-8)) if (!best || sample.ms > best.ms) best = sample;
      if (best && source && best.ms >= duration / 2) best.source = source;
    },
    reset(at: number) {
      samples = [];
      since = at;
    },
    summary() {
      let longest: { ms: number; source: string } | undefined;
      for (const sample of samples) if (!longest || sample.ms > longest.ms) longest = sample;
      return {
        count: samples.length,
        meanMs: samples.length ? sum(samples.map(sample => sample.ms)) / samples.length : 0,
        slow: samples.filter(sample => sample.ms > slowFrameMs).length,
        longestMs: longest?.ms ?? 0,
        longestSource: longest?.source ?? "",
      };
    },
  };
}

export function formatMs(value: number) {
  return `${value < 10 ? value.toFixed(2) : value.toFixed(1)} ms`;
}

/**
 * Reload a page only when the room that served it is gone. The dev host stamps the page with its
 * boot id and build generation, so a page served just before a swap or by an earlier process reloads.
 */
export function reloadNeeded(
  page: { generation?: number; boot?: string },
  status: Pick<DevStatus, "generation" | "boot">,
) {
  if (page.generation === undefined || !page.boot) return false;
  return page.boot !== status.boot || page.generation !== status.generation;
}

const titles = new Map([
  ["build", "Build failed"],
  ["watch", "Watching stopped"],
  ["room", "Match stopped"],
  ["project", "Project error"],
]);

/** The seats page shows at most this many frames. */
export const maxFrames = 8;
/** The CSS size of each frame before the page scales it. */
export const frameSizes = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 720 } };

type Size = { width: number; height: number };

/** Scale a frame down until it fits. Never enlarge it. */
export function frameScale(frame: Size, space: Size) {
  return Math.max(0.1, Math.min(1, space.width / frame.width, space.height / frame.height));
}

export const seatPrefix = "simwren-seat-";
/** The window name of a frame on the seats page. The dev host gives this name exactly this slot. */
export const seatName = (slot: number) => seatPrefix + slot;

/** What the seats page must say about the number of seats. */
export function seatsNote(slots: number | undefined) {
  if (slots === undefined)
    return "The host of this project does not report its seats. Open the game in one tab for each player.";
  return slots > maxFrames ? `This page shows the first ${maxFrames} of ${slots} seats.` : "";
}

/** The text of one failure in the banner, or undefined when it works. */
export function bannerText(build: Build) {
  if (build.ok) return undefined;
  const title = titles.get(build.code ?? "") ?? "Reload failed";
  const where = build.file
    ? `${build.file}:${build.line ?? 1}:${build.column ?? 1}`
    : (build.reason ?? "Unknown failure.");
  const message = build.file ? (build.message ?? build.reason ?? "") : (build.message ?? "");
  return { title, where, message, next: build.nextStep ?? "" };
}

/** Each failure that the banner shows: a stopped watcher first, then the latest build, then the room. */
export function bannerTexts(status: Pick<DevStatus, "watch" | "build" | "room">) {
  return [status.watch, status.build, status.room].map(bannerText).filter(text => text !== undefined);
}

/** Each tab shows and reports this many different errors. More would only repeat the cause. */
export const maxPageErrors = 5;
/**
 * The longest message, path and source line of a page error. With JSON escapes of six bytes for each
 * character, a report still fits in `maxReportBytes`.
 */
export const pageErrorLimits = { message: 400, file: 100, source: 100 };
export const maxReportBytes = 4096;

/** One error of the game page. `file` is a path in the project, or the URL path of an SDK file. */
export interface PageError {
  message: string;
  file?: string;
  line?: number;
  column?: number;
  source?: string;
}

/** Put text from the page on one line and cut it, so it cannot imitate other output or fill a log. */
export function oneLine(text: string, max: number) {
  const line = text
    .slice(0, max * 4)
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Name the project file behind a URL of the page. Other origins, such as extensions, give undefined. */
function pageFile(url: string, origin: string) {
  if (!url.startsWith(`${origin}/`) || !URL.canParse(url)) return undefined;
  const { pathname } = new URL(url);
  if (pathname === "/") return "index.html";
  const built = /\.m?js$/.test(pathname) && !pathname.startsWith("/simwren-");
  return oneLine(built ? `dist${pathname}` : pathname, pageErrorLimits.file);
}

/** The URL and position of the first frame in a Chromium, Firefox or Safari stack. */
function firstFrame(stack: string) {
  // A long message comes before the frames, so read the end of the stack.
  const frame = /^(?: *at (?:.*\()?|[^@\n]*@)([\w+.-]+:\/\/\S+?):(\d+):(\d+)\)?$/m.exec(stack.slice(-20_000));
  return { url: frame?.[1] ?? "", line: Number(frame?.[2] ?? 0), column: Number(frame?.[3] ?? 0) };
}

/** Read text from a value that game code threw. Its getters and toString can throw too. */
function textOf(read: () => unknown) {
  try {
    return String(read() ?? "");
  } catch {
    return "";
  }
}

/** The fields of an `error` or `unhandledrejection` event that name its cause. */
export interface PageEvent {
  message?: unknown;
  filename?: string;
  lineno?: number;
  colno?: number;
  reason?: unknown;
  target?: unknown;
}

/**
 * Describe an error event of the page. `url` is the file to read the line from. Return undefined for
 * other origins, the developer tools and events that are no fault of the game.
 */
export function pageError(event: PageEvent, origin: string): (PageError & { url: string }) | undefined {
  let message: string;
  let at: { url: string; line: number; column: number };
  const script = event.target as { tagName?: string; src?: string } | null | undefined;
  // A failed image or sound also sends an event, and the game can handle it.
  if (script?.tagName && script.tagName !== "SCRIPT") return undefined;
  if (script?.tagName) {
    message = "The browser cannot load this script or one of its imports.";
    at = { url: script.src ?? "", line: 0, column: 0 };
  } else if ("reason" in event) {
    message = textOf(() => event.reason);
    at = firstFrame(textOf(() => (event.reason as { stack?: unknown } | null)?.stack));
  } else {
    message = textOf(() => event.message).replace(/^Uncaught /, "");
    at = { url: event.filename ?? "", line: event.lineno ?? 0, column: event.colno ?? 0 };
  }
  const file = at.url ? pageFile(at.url, origin) : undefined;
  if ((at.url && !file) || file?.startsWith("/simwren-dev/")) return undefined;
  // Browsers send this after an observer callback that changes the layout. The next frame continues.
  if (message.startsWith("ResizeObserver loop")) return undefined;
  return {
    message: oneLine(message, pageErrorLimits.message) || "The page threw a value without text.",
    url: at.url,
    ...(file ? { file } : {}),
    ...(file && at.line > 0 ? { line: at.line } : {}),
    ...(file && at.line > 0 && at.column > 0 ? { column: at.column } : {}),
  };
}

/** The file, line and column of a page error, as far as the browser knows them. */
export function pagePlace({ file, line, column }: Pick<PageError, "file" | "line" | "column">) {
  return [file, line, column].filter(part => part !== undefined).join(":");
}

export function pageErrorStep(watching: boolean) {
  return watching
    ? "Fix the game code and save it to reload the page."
    : "Fix the game code and restart dev.";
}

/** The banner text of the errors in this tab. It gives the first one, because later ones often follow from it. */
export function pageErrorText(errors: readonly PageError[], watching: boolean) {
  const [first] = errors;
  if (!first) return undefined;
  const more = errors.length - 1;
  const others = more
    ? ` This page has ${more} more ${more === 1 ? "error" : "errors"}. See the terminal of dev.`
    : "";
  return {
    title: "Page error",
    where: pagePlace(first) || "The browser gives no file.",
    message: [first.message, first.source].filter(Boolean).join("\n"),
    next: pageErrorStep(watching) + others,
  };
}

/** What a reload did to the match, for the page and stderr. */
export function matchText(match: DevStatus["match"]) {
  if (!match) return "";
  return match.kept ? `Kept the match at tick ${match.tick}.` : `Started a new match: ${match.reason}.`;
}

/** The delay of the player connections, or nothing without one. */
export function lagText(status: Pick<DevStatus, "lag" | "jitter"> | undefined) {
  const { lag = 0, jitter = 0 } = status ?? {};
  if (!lag) return undefined;
  return {
    pill: `Lag ${lag} ms`,
    note: `--lag delays each message by ${lag} ms${jitter ? `, plus or minus up to ${jitter} ms,` : ""} in each direction.`,
  };
}

/** The pill text and its description. The accessible name stays "Diagnostics". */
export function pillText(
  status: Pick<DevStatus, "building" | "simulation" | "lag"> | undefined,
  online: boolean,
  frame: { count: number; meanMs: number },
) {
  const sim = !online
    ? "offline"
    : status?.building
      ? "Building…"
      : status?.simulation.sampled
        ? formatMs(status.simulation.meanMs)
        : "idle";
  const frameText = frame.count ? formatMs(frame.meanMs) : "–";
  const lag = lagText(status)?.pill ?? "";
  return {
    sim: `Sim ${sim}`,
    frame: `Frame ${frameText}`,
    lag,
    description: `Simulation ${sim}${sim.endsWith("ms") ? " per tick" : ""}. Browser frame ${frame.count ? frameText : "not measured"}.${lag ? ` ${lag} in each direction.` : ""}`,
  };
}

export type Mark = "changed" | "diverged";

export const marks: Record<Mark, { glyph: string; label: string }> = {
  changed: { glyph: "~", label: "changed since the previous tick" },
  diverged: { glyph: "≠", label: "differs on replay" },
};

export interface StateLine {
  text: string;
  path?: string;
  mark?: Mark;
  /** The value from the current rules, on the first field that differs. */
  actual?: string;
}

/** The key that `path` adds to its direct parent, or undefined when it names something else. */
function directKey(parent: string, path: string, array: boolean) {
  if (!path.startsWith(parent)) return undefined;
  // The three forms of fieldPath: .name, [index] and ["other name"].
  const match = /^(?:\.([\w$]+)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\])$/.exec(path.slice(parent.length));
  if (!match) return undefined;
  const [, name, index, quoted] = match;
  if (array) return index;
  return quoted === undefined ? name : (JSON.parse(quoted) as string);
}

/**
 * Pretty JSON with one element per line, so each path can mark its own line. A field that differs
 * because only the current rules have it gets an extra line at the end of its parent.
 */
export function stateLines(
  value: unknown,
  marked: ReadonlyMap<string, Mark>,
  actual?: { path: string; value: string },
) {
  const out: StateLine[] = [];
  function line(indent: number, text: string, path: string | undefined) {
    const entry: StateLine = { text: "  ".repeat(indent) + text };
    const mark = path === undefined ? undefined : marked.get(path);
    if (mark && path !== undefined) {
      entry.path = path;
      entry.mark = mark;
      if (mark === "diverged" && actual?.path === path) entry.actual = actual.value;
    }
    out.push(entry);
  }
  function visit(item: unknown, path: string, indent: number, label: string, comma: string) {
    if (item === null || typeof item !== "object") {
      line(indent, label + JSON.stringify(item) + comma, path);
      return;
    }
    const array = Array.isArray(item);
    const keys = Object.keys(item);
    const [open, close] = array ? ["[", "]"] : ["{", "}"];
    const added = actual && directKey(path, actual.path, array);
    const absent = added !== undefined && !Object.hasOwn(item, added);
    if (!keys.length && !absent) return line(indent, label + open + close + comma, path);
    line(indent, label + open, path);
    keys.forEach((key, index) => {
      const child = (item as Record<string, unknown>)[key];
      const next = index < keys.length - 1 ? "," : "";
      visit(child, fieldPath(path, key, array), indent + 1, array ? "" : `${JSON.stringify(key)}: `, next);
    });
    if (absent) line(indent + 1, `${array ? "" : `${JSON.stringify(added)}: `}absent`, actual?.path);
    line(indent, close + comma, undefined);
  }
  visit(value, "$", 0, "", "");
  return out;
}

/** A short list of changed paths for the state title. */
export function changeSummary(paths: readonly string[], truncated = false, shown = 8) {
  if (!paths.length) return "No fields changed since the previous tick.";
  const more = paths.length - shown;
  const list = paths.slice(0, shown).join(", ");
  const rest = more > 0 || truncated ? ` and ${truncated ? "more" : `${more} more`}` : "";
  return `Changed: ${list}${rest}.`;
}

export interface LiveSummary {
  ticks: number;
  /** The match tick of trace tick 0. */
  startTick: number;
  /** The match tick at which the match went on after a reload. */
  keptTick?: number;
  /** Why the recording has no later ticks. */
  stopped?: string;
  /** The error of a game callback that stopped the match. */
  failed?: { reason?: string; message?: string };
}

/** What the reader must know about the recording of a live match. */
export function liveNotes({ ticks, startTick, keptTick, stopped, failed }: LiveSummary) {
  const notes: string[] = [];
  if (failed) {
    const after = stopped ? "" : ` after match tick ${startTick + ticks}`;
    notes.push([`The match stopped${after}.`, failed.reason, failed.message].filter(Boolean).join(" "));
  }
  if (startTick && startTick === keptTick) {
    notes.push(
      `A reload kept this match. Tick 0 here is match tick ${startTick}. Earlier ticks ran before the reload and are not here.`,
    );
  } else if (startTick) {
    notes.push(
      `This match is too long to hold from the start. Tick 0 here is match tick ${startTick}. Earlier ticks are gone.`,
    );
  }
  if (stopped) notes.push(`${stopped} Later ticks have no recording.`);
  return notes;
}

/** Tell the reader whether a replay result still matches the rules that run now. */
export function replayNote(
  ran: { boot: string; generation: number; buildOk: boolean },
  now: { boot: string; generation: number },
) {
  // Each start of dev counts its builds from 1 and keeps no earlier trace.
  if (ran.boot !== now.boot) return "Stale: dev restarted after this replay. Open the match or trace again.";
  if (ran.generation !== now.generation) {
    return `Stale: build ${now.generation} replaced the rules after this replay. Replay again.`;
  }
  if (!ran.buildOk) {
    return `The latest build failed. This replay used the last successful build, ${ran.generation}.`;
  }
  return "";
}
