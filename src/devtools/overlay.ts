// The dev host adds this script to the game page. Deployed hosts never serve it.
// It owns no game state. It reads build status and step timing from the dev host,
// measures browser frames locally and reloads the page after each successful build.

type Build = {
  ok: boolean;
  reason?: string;
  nextStep?: string;
  file?: string;
  line?: number;
  column?: number;
  message?: string;
};
type Simulation = {
  steps: number;
  sampled: number;
  lastMs: number;
  meanMs: number;
  maxMs: number;
  intervalMs: number;
  slowest: { tick: number; ms: number }[];
};
type Status = { generation: number; build: Build; simulation: Simulation };

/** Treat a frame over 50 ms as slow, like the browser's long animation frame threshold. */
const slowFrameMs = 50;
const prefix = "/simwren-dev/";

const style = `
:host { all: initial; }
* { box-sizing: border-box; }
.root { font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #f4f1ea; }
.banner { position: fixed; inset: 0 0 auto 0; z-index: 2147483647; background: #5c1a1a; border-bottom: 3px solid #ff8a7a;
  padding: 10px 16px; display: grid; gap: 2px; box-shadow: 0 4px 16px #0006; }
.banner[hidden], .panel[hidden] { display: none; }
.banner strong { color: #ffd6cf; }
.where { color: #fff; font-weight: bold; }
.pill { position: fixed; right: 12px; bottom: 12px; z-index: 2147483646; border: 1px solid #ffffff40; border-radius: 999px;
  background: #15152ee6; color: inherit; font: inherit; padding: 6px 12px; cursor: pointer; box-shadow: 0 2px 10px #0006; }
.pill:focus-visible, a:focus-visible { outline: 2px solid #ffda76; outline-offset: 2px; }
.pill .sim { color: #9fd8ff; }
.pill .frame { color: #ffda76; }
.pill.offline { color: #ffb3a8; }
.panel { position: fixed; right: 12px; bottom: 52px; z-index: 2147483646; width: min(340px, calc(100vw - 24px));
  background: #15152ef2; border: 1px solid #ffffff40; border-radius: 10px; padding: 12px 14px; box-shadow: 0 4px 18px #0008; }
h2 { font: inherit; font-weight: bold; margin: 0 0 4px; }
h2.sim { color: #9fd8ff; }
h2.frame { color: #ffda76; margin-top: 10px; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 0 12px; margin: 0; }
dt { color: #c9c4dc; }
dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
p { margin: 8px 0 0; color: #c9c4dc; }
a { color: #ffda76; }
`;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function ms(value: number) {
  return `${value < 10 ? value.toFixed(2) : value.toFixed(1)} ms`;
}

function rows(list: HTMLDListElement, entries: [string, string][]) {
  list.replaceChildren(
    ...entries.flatMap(([term, value]) => {
      const dt = element("dt");
      dt.textContent = term;
      const dd = element("dd");
      dd.textContent = value;
      return [dt, dd];
    }),
  );
}

const host = element("div", { "data-simwren-dev": "" });
const shadow = host.attachShadow({ mode: "open" });
const sheet = element("style");
sheet.textContent = style;
const root = element("div", { class: "root" });
const banner = element("div", { class: "banner", role: "alert", hidden: "" });
const pill = element("button", { class: "pill", type: "button", "aria-expanded": "false" });
const panel = element("section", { class: "panel", "aria-label": "Simwren diagnostics", hidden: "" });
const simTitle = element("h2", { class: "sim" });
simTitle.textContent = "Simulation · server";
const simList = element("dl");
const frameTitle = element("h2", { class: "frame" });
frameTitle.textContent = "Browser frames · this tab";
const frameList = element("dl");
const note = element("p");
const link = element("a", { href: `${prefix}debugger`, target: "_blank", rel: "noopener" });
link.textContent = "Open the replay debugger";
note.append(
  "Simulation time is the rules step on the server. Frame time is the gap between paints here. ",
  link,
);
panel.append(simTitle, simList, frameTitle, frameList, note);
root.append(banner, panel, pill);
shadow.append(sheet, root);

pill.addEventListener("click", () => {
  const open = panel.hidden;
  panel.hidden = !open;
  pill.setAttribute("aria-expanded", String(open));
});

let simulation: Simulation | undefined;
let generation: number | undefined;
let online = true;

// Browser frame time: the interval between animation frames while the page is visible.
const frames: number[] = [];
let slowFrames = 0;
let worst = { ms: 0, source: "" };
let last = 0;
function frame(now: number) {
  if (last && !document.hidden) {
    const gap = now - last;
    // A long gap without a paint usually means a background tab, not a slow frame.
    if (gap < 1000) {
      frames.push(gap);
      if (frames.length > 240) frames.shift();
      if (gap > slowFrameMs) slowFrames++;
      if (gap > worst.ms) worst = { ms: gap, source: worst.source };
    }
  }
  last = now;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
document.addEventListener("visibilitychange", () => {
  last = 0;
});

// Chromium attributes long animation frames to scripts. Other browsers show the gap only.
type LongFrame = PerformanceEntry & {
  scripts?: { sourceURL?: string; sourceFunctionName?: string; duration?: number }[];
};
try {
  if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as LongFrame[]) {
        if (entry.duration < worst.ms) continue;
        const script = [...(entry.scripts ?? [])].sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0))[0];
        const file = script?.sourceURL ? new URL(script.sourceURL, location.href).pathname : "";
        const name = script?.sourceFunctionName ? ` ${script.sourceFunctionName}` : "";
        worst = { ms: entry.duration, source: file ? file + name : "" };
      }
    }).observe({ type: "long-animation-frame", buffered: true });
  }
} catch {
  // Frame gaps still work without script attribution.
}

function render() {
  const mean = frames.length ? frames.reduce((a, b) => a + b, 0) / frames.length : 0;
  const sim = simulation;
  const simText = !online ? "offline" : sim?.sampled ? ms(sim.meanMs) : "idle";
  pill.replaceChildren();
  const simSpan = element("span", { class: "sim" });
  simSpan.textContent = `Sim ${simText}`;
  const frameSpan = element("span", { class: "frame" });
  frameSpan.textContent = `Frame ${frames.length ? ms(mean) : "–"}`;
  pill.append(simSpan, " · ", frameSpan);
  pill.classList.toggle("offline", !online);
  pill.setAttribute(
    "aria-label",
    `Diagnostics. Simulation ${simText} per tick. Browser frame ${frames.length ? ms(mean) : "not measured"}.`,
  );
  const slowest = sim?.slowest[0];
  rows(simList, [
    ["Steps timed", String(sim?.steps ?? 0)],
    ["Mean step", ms(sim?.meanMs ?? 0)],
    ["Last step", ms(sim?.lastMs ?? 0)],
    ["Slowest step", slowest ? `${ms(slowest.ms)} at tick ${slowest.tick}` : "–"],
    ["Tick interval", sim?.intervalMs ? ms(sim.intervalMs) : "–"],
  ]);
  rows(frameList, [
    ["Frames timed", String(frames.length)],
    ["Mean frame", frames.length ? ms(mean) : "–"],
    ["Slow frames", `${slowFrames} over ${slowFrameMs} ms`],
    ["Longest frame", worst.ms ? ms(worst.ms) : "–"],
    ["Longest frame script", worst.source || "–"],
  ]);
}

function showBuild(build: Build) {
  banner.hidden = build.ok;
  if (build.ok) return banner.replaceChildren();
  const title = element("strong");
  title.textContent = "Build failed";
  const where = element("span", { class: "where" });
  where.textContent = build.file ? `${build.file}:${build.line}:${build.column}` : (build.reason ?? "");
  const message = element("span");
  message.textContent = build.message ?? build.reason ?? "";
  const next = element("span");
  next.textContent = build.nextStep ?? "";
  banner.replaceChildren(title, where, message, next);
}

const events = new EventSource(`${prefix}events`);
events.addEventListener("status", event => {
  const status: Status = JSON.parse((event as MessageEvent<string>).data);
  online = true;
  // A newer build replaced the room. Load its page and client code.
  if (generation !== undefined && status.generation !== generation) return location.reload();
  generation = status.generation;
  simulation = status.simulation;
  showBuild(status.build);
  render();
});
events.addEventListener("simulation", event => {
  simulation = JSON.parse((event as MessageEvent<string>).data);
});
events.addEventListener("error", () => {
  online = false;
  render();
});

setInterval(render, 500);
render();
document.documentElement.append(host);

export {};
