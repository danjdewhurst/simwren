// The dev host adds this script to the game page. Deployed hosts never serve it.
// It owns no game state. It reads build status and step timing from the dev host,
// measures browser frames locally and reloads the page after each successful build.
import {
  bannerText,
  type Build,
  type DevStatus,
  formatMs,
  frameMeter,
  frameWindow,
  pillText,
  reloadNeeded,
  type Simulation,
  slowFrameMs,
} from "./model.ts";

const prefix = "/simwren-dev/";
const collapsedKey = "simwren-dev-overlay";

const style = `
:host { all: initial; }
* { box-sizing: border-box; }
.root { font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #f4f1ea; }
.banner { position: fixed; inset: 0 0 auto 0; z-index: 2147483647; background: #5c1a1a; border-bottom: 3px solid #ff8a7a;
  padding: 10px 16px; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; box-shadow: 0 4px 16px #0006;
  max-height: 40vh; overflow: auto; overflow-wrap: anywhere; }
.banner .text { display: grid; gap: 2px; min-width: 0; }
.banner.collapsed .detail { display: none; }
.banner[hidden], .panel[hidden], .pill[hidden], .show[hidden] { display: none; }
.banner strong { color: #ffd6cf; }
.where { color: #fff; font-weight: bold; }
button { font: inherit; color: inherit; cursor: pointer; }
.banner button { align-self: start; background: #ffffff1a; border: 1px solid #ffffff66; border-radius: 6px; padding: 2px 8px; }
.dock { position: fixed; right: 12px; bottom: 12px; z-index: 2147483646; display: flex; gap: 4px; align-items: center; }
.pill, .hide, .show { border: 1px solid #ffffff40; border-radius: 999px; background: #15152ee6; padding: 6px 12px; box-shadow: 0 2px 10px #0006; }
.hide, .show { min-width: 32px; min-height: 32px; padding: 4px 9px; }
button:focus-visible, a:focus-visible { outline: 2px solid #ffda76; outline-offset: 2px; }
.pill .sim { color: #9fd8ff; }
.pill .frame { color: #ffda76; }
.pill.offline { color: #ffb3a8; }
.pill.building .sim { color: #ffffff; }
.panel { position: fixed; right: 12px; bottom: 52px; z-index: 2147483646; width: min(340px, calc(100vw - 24px));
  max-height: calc(100dvh - 64px); overflow: auto;
  background: #15152ef2; border: 1px solid #ffffff40; border-radius: 10px; padding: 12px 14px; box-shadow: 0 4px 18px #0008; }
h2 { font: inherit; font-weight: bold; margin: 0 0 4px; }
h2.sim { color: #9fd8ff; }
h2.frame { color: #ffda76; margin-top: 10px; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 0 12px; margin: 0; }
dt { color: #c9c4dc; }
dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
p { margin: 8px 0 0; color: #c9c4dc; }
a { color: #ffda76; }
.panel .reset { margin-top: 8px; background: #ffffff1a; border: 1px solid #ffffff66; border-radius: 6px; padding: 2px 8px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
`;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  text?: string,
) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function readSession(key: string) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    // The choice lasts for this page only.
  }
}

/** A definition list with fixed terms. Updates change only the text of each value. */
function definitions(terms: string[]) {
  const list = element("dl");
  const values = terms.map(term => {
    const value = element("dd");
    list.append(element("dt", {}, term), value);
    return value;
  });
  return {
    list,
    set(texts: string[]) {
      texts.forEach((text, index) => {
        const value = values[index];
        if (value && value.textContent !== text) value.textContent = text;
      });
    },
  };
}

// The dev host stamps this page with its boot id and build generation.
const stamp = document.querySelector<HTMLScriptElement>("script[data-simwren-boot]");
const page = {
  boot: stamp?.dataset.simwrenBoot,
  generation: stamp?.dataset.simwrenGeneration ? Number(stamp.dataset.simwrenGeneration) : undefined,
};

const host = element("div", { "data-simwren-dev": "" });
const shadow = host.attachShadow({ mode: "open" });
try {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(style);
  shadow.adoptedStyleSheets = [sheet];
} catch {
  shadow.append(element("style", {}, style));
}
const root = element("div", { class: "root" });

const banner = element("div", { class: "banner", role: "region", "aria-label": "Build status", hidden: "" });
const bannerBody = element("div", { class: "text", role: "alert" });
const bannerToggle = element("button", { type: "button", "aria-expanded": "true" }, "Hide details");
banner.append(bannerBody, bannerToggle);
let bannerKey = "";
bannerToggle.addEventListener("click", () => {
  const collapsed = !banner.classList.contains("collapsed");
  banner.classList.toggle("collapsed", collapsed);
  bannerToggle.textContent = collapsed ? "Show details" : "Hide details";
  bannerToggle.setAttribute("aria-expanded", String(!collapsed));
});

const dock = element("div", { class: "dock" });
const pill = element("button", {
  class: "pill",
  type: "button",
  "aria-expanded": "false",
  "aria-controls": "simwren-dev-panel",
  // A stable name that starts with the visible text. The changing numbers are the description.
  "aria-label": "Sim and frame times",
  "aria-describedby": "simwren-dev-pill-description",
});
const pillSim = element("span", { class: "sim" });
const pillFrame = element("span", { class: "frame" });
pill.append(pillSim, " · ", pillFrame);
const pillDescription = element("span", { id: "simwren-dev-pill-description", class: "visually-hidden" });
const hide = element("button", { class: "hide", type: "button", "aria-label": "Hide diagnostics" }, "×");
const show = element(
  "button",
  { class: "show", type: "button", "aria-label": "Show diagnostics", hidden: "" },
  "◂",
);
dock.append(pill, hide, show, pillDescription);

const panel = element("section", {
  class: "panel",
  id: "simwren-dev-panel",
  "aria-label": "Simwren diagnostics",
  hidden: "",
});
const simTitle = element("h2", { class: "sim" }, "Simulation · server");
const simList = definitions([
  "Steps timed",
  "Mean step",
  "Mean publish",
  "Last step",
  "Slowest step",
  "Tick interval",
]);
const frameTitle = element("h2", { class: "frame" }, `Browser frames · last ${frameWindow}`);
const frameList = definitions([
  "Frames timed",
  "Mean frame",
  "Slow frames",
  "Longest frame",
  "Longest frame script",
]);
const reset = element("button", { class: "reset", type: "button" }, "Reset frame times");
const note = element("p");
const link = element(
  "a",
  { href: `${prefix}debugger`, target: "_blank", rel: "noopener" },
  "Open the replay debugger",
);
note.append(
  "Simulation time is the rules step on the server. Frame time is the gap between paints in this tab. ",
  link,
);
panel.append(simTitle, simList.list, frameTitle, frameList.list, reset, note);
// The panel follows the pill in the DOM, so Tab moves from the pill into it.
root.append(banner, dock, panel);
shadow.append(root);

function openPanel(open: boolean) {
  panel.hidden = !open;
  pill.setAttribute("aria-expanded", String(open));
}

pill.addEventListener("click", event => {
  openPanel(panel.hidden !== false);
  // A pointer click should not leave a focus ring on the pill.
  if (event.detail > 0) pill.blur();
});
shadow.addEventListener("keydown", event => {
  if ((event as KeyboardEvent).key !== "Escape" || panel.hidden) return;
  openPanel(false);
  pill.focus();
});

function collapse(collapsed: boolean, focus = false) {
  pill.hidden = collapsed;
  hide.hidden = collapsed;
  show.hidden = !collapsed;
  if (collapsed) openPanel(false);
  writeSession(collapsedKey, collapsed ? "collapsed" : null);
  if (focus) (collapsed ? show : pill).focus();
}
hide.addEventListener("click", () => collapse(true, true));
show.addEventListener("click", () => collapse(false, true));
collapse(readSession(collapsedKey) === "collapsed");

let status: DevStatus | undefined;
let online = false;

// Browser frame time: the interval between animation frames while the page is visible.
const meter = frameMeter(performance.now());
let last = 0;
function frame(now: number) {
  if (last && !document.hidden) meter.frame(now - last, now);
  last = now;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
document.addEventListener("visibilitychange", () => {
  last = 0;
});
reset.addEventListener("click", () => {
  meter.reset(performance.now());
  render();
});

// Chromium attributes long animation frames to scripts. Other browsers show the gap only.
type LongFrame = PerformanceEntry & {
  scripts?: { sourceURL?: string; sourceFunctionName?: string; duration?: number }[];
};
try {
  if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as LongFrame[]) {
        const script = [...(entry.scripts ?? [])].sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0))[0];
        const file = script?.sourceURL ? new URL(script.sourceURL, location.href).pathname : "";
        const name = script?.sourceFunctionName ? ` ${script.sourceFunctionName}` : "";
        meter.longFrame(entry.duration, file ? file + name : "");
      }
    }).observe({ type: "long-animation-frame" });
  }
} catch {
  // Frame gaps still work without script attribution.
}

function render() {
  const frames = meter.summary();
  const sim: Simulation | undefined = status?.simulation;
  const text = pillText(status, online, frames);
  if (pillSim.textContent !== text.sim) pillSim.textContent = text.sim;
  if (pillFrame.textContent !== text.frame) pillFrame.textContent = text.frame;
  if (pillDescription.textContent !== text.description) pillDescription.textContent = text.description;
  pill.classList.toggle("offline", !online);
  pill.classList.toggle("building", Boolean(status?.building));
  const slowest = sim?.slowest[0];
  simList.set([
    String(sim?.steps ?? 0),
    formatMs(sim?.meanMs ?? 0),
    formatMs(sim?.publishMeanMs ?? 0),
    formatMs(sim?.lastMs ?? 0),
    slowest ? `${formatMs(slowest.ms)} at tick ${slowest.tick}` : "–",
    sim?.intervalMs ? formatMs(sim.intervalMs) : "–",
  ]);
  frameList.set([
    String(frames.count),
    frames.count ? formatMs(frames.meanMs) : "–",
    `${frames.slow} over ${slowFrameMs} ms`,
    frames.longestMs ? formatMs(frames.longestMs) : "–",
    frames.longestSource || "–",
  ]);
}

function showBuild(build: Build) {
  const text = bannerText(build);
  banner.hidden = !text;
  const key = JSON.stringify(text ?? null);
  // Rebuild the alert only when the failure changes, so screen readers announce it once.
  if (key === bannerKey) return;
  bannerKey = key;
  if (!text) return bannerBody.replaceChildren();
  bannerBody.replaceChildren(
    element("strong", {}, text.title),
    element("span", { class: "where" }, text.where),
    ...(text.message ? [element("span", { class: "detail" }, text.message)] : []),
    element("span", { class: "detail" }, text.next),
  );
}

let retry = 250;
function connect() {
  const socket = new WebSocket(
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${prefix}events`,
  );
  socket.addEventListener("message", event => {
    const message = JSON.parse(String(event.data)) as { type: string } & Record<string, unknown>;
    online = true;
    retry = 250;
    if (message.type === "simulation" && status) {
      status = { ...status, simulation: message as unknown as Simulation };
      return;
    }
    if (message.type !== "status") return;
    const next = message as unknown as DevStatus;
    // A newer build or another dev process replaced the room. Load its page and client code.
    if (reloadNeeded(page, next)) return location.reload();
    status = next;
    showBuild(next.watch.ok ? next.build : next.watch);
    render();
  });
  socket.addEventListener("close", () => {
    online = false;
    render();
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 5000);
  });
}
connect();

setInterval(render, 500);
render();
document.documentElement.append(host);
