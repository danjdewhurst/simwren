// The dev host adds this script to the game page. Deployed hosts never serve it.
// It owns no game state. It reads build status and step timing from the dev host,
// measures browser frames locally and reloads the page after each successful build.
import {
  bannerTexts,
  type DevStatus,
  formatMs,
  frameMeter,
  frameWindow,
  lagText,
  matchText,
  maxPageErrors,
  oneLine,
  type PageError,
  type PageEvent,
  pageError,
  pageErrorLimits,
  pageErrorText,
  pillText,
  reloadNeeded,
  seatPrefix,
  type Simulation,
  slowFrameMs,
  trafficText,
} from "./model.ts";

const prefix = "/simwren-dev/";
const cadenceGuide = "https://github.com/danjdewhurst/simwren/blob/main/docs/rooms.md#snapshot-cadence";
const collapsedKey = "simwren-dev-overlay";
/** The seats page shows one overlay for all its frames. A frame still reloads itself and sends its errors. */
const seatsPage = location.pathname === `${prefix}seats`;
const framed = parent !== window && window.name.startsWith(seatPrefix);

const style = `
:host { all: initial; }
* { box-sizing: border-box; }
.root { font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #f4f1ea; }
.banner { position: fixed; inset: 0 0 auto 0; z-index: 2147483647; background: #5c1a1a; border-bottom: 3px solid #ff8a7a;
  padding: 10px 16px; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; box-shadow: 0 4px 16px #0006;
  max-height: 40vh; overflow: auto; overflow-wrap: anywhere; }
.banner .text { display: grid; gap: 2px; min-width: 0; }
.banner .detail { white-space: pre-line; }
.banner.collapsed .detail { display: none; }
.match { position: fixed; right: 12px; bottom: 52px; z-index: 2147483646; max-width: min(340px, calc(100vw - 24px));
  max-height: 40vh; overflow: auto; overflow-wrap: anywhere; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px;
  background: #15152ef2; border: 1px solid #ffffff40; border-radius: 10px; padding: 8px 10px; box-shadow: 0 4px 18px #0008; }
.match span, .panel .kept { white-space: pre-line; }
.match button, .panel .restart { background: #ffffff1a; border: 1px solid #ffffff66; border-radius: 6px; padding: 2px 8px; }
.panel .kept { margin: 0 0 6px; }
.panel .restart { margin-bottom: 10px; }
.match[hidden], .match button[hidden], .panel button[hidden], .banner[hidden], .panel[hidden], .pill[hidden], .show[hidden] { display: none; }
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
.pill .lag { color: #b6e3a1; white-space: nowrap; }
.pill .lag:empty { display: none; }
.pill .lag::before { content: " · "; color: #f4f1ea; }
/* A phone has no space for three values. The panel shows the frame time too. */
@media (max-width: 440px) { .pill.slow .time { display: none; } }
.pill.offline { color: #ffb3a8; }
.pill.building .sim { color: #ffffff; }
.panel { position: fixed; right: 12px; bottom: 52px; z-index: 2147483646; width: min(340px, calc(100vw - 24px));
  max-height: calc(100dvh - 64px); overflow: auto;
  background: #15152ef2; border: 1px solid #ffffff40; border-radius: 10px; padding: 12px 14px; box-shadow: 0 4px 18px #0008; }
h2 { font: inherit; font-weight: bold; margin: 0 0 4px; }
h2.sim { color: #9fd8ff; }
h2.frame { color: #ffda76; margin-top: 10px; }
h2.network { color: #b6e3a1; margin-top: 10px; }
.panel h2 + p, .panel dl + p { margin-top: 2px; }
.panel .heavy { color: #ffb3a8; }
.panel p:empty, .panel p[hidden] { display: none; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 0 12px; margin: 0; }
dt { color: #c9c4dc; }
dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
p { margin: 8px 0 0; color: #c9c4dc; }
a { color: #ffda76; }
.panel .reset { margin-top: 8px; background: #ffffff1a; border: 1px solid #ffffff66; border-radius: 6px; padding: 2px 8px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
`;

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  text?: string,
) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

export function readSession(key: string) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSession(key: string, value: string | null) {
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

const banner = element("div", { class: "banner", role: "region", "aria-label": "Dev status", hidden: "" });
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
const pillLag = element("span", { class: "lag" });
const pillTime = element("span", { class: "time" });
pillTime.append(" · ", pillFrame);
pill.append(pillSim, pillTime, pillLag);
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
const restartButton = () => {
  const button = element("button", { class: "restart", type: "button", hidden: "" }, "Restart match");
  button.addEventListener("click", async () => {
    try {
      const headers = { "Content-Type": "application/json" };
      await fetch(`${prefix}restart`, { method: "POST", headers, body: "{}" });
    } catch {
      // The host stopped. The button of the overlay shows that.
    }
  });
  return button;
};
// With --keep-match, say what a reload did to the match. The details have the same text and button.
const matchNotice = element("div", { class: "match", hidden: "" });
const matchStatus = element("span", { role: "status" });
const noticeRestart = restartButton();
const matchClose = element("button", { type: "button", "aria-label": "Hide this message" }, "×");
matchNotice.append(matchStatus, noticeRestart, matchClose);
const panelMatch = element("p", { class: "kept" });
const panelRestart = restartButton();
/** The closed message and its build. The next build can start a new match for the same reason. */
let closedMatch = "";
const matchKey = (text: string | null) => `${status?.boot} ${status?.generation} ${text}`;
matchClose.addEventListener("click", () => {
  closedMatch = matchKey(matchStatus.textContent);
  render();
  pill.focus();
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
const networkTitle = element("h2", { class: "network" }, "Network · server to player");
const networkList = element("dl");
const lagNote = element("p");
const networkNote = element("p");
const heavyText = element("span");
const heavy = element("p", { class: "heavy", hidden: "" });
heavy.append(
  heavyText,
  element("a", { href: cadenceGuide, target: "_blank", rel: "noopener" }, "snapshot cadence"),
  ".",
);
const reset = element("button", { class: "reset", type: "button" }, "Reset frame times");
const note = element("p");
const link = element(
  "a",
  { href: `${prefix}debugger`, target: "_blank", rel: "noopener" },
  "Open the replay debugger",
);
const seatsLink = element(
  "a",
  { href: `${prefix}seats`, target: "_blank", rel: "noopener" },
  "Show every seat",
);
const seatsNote = element("p", { hidden: "" });
seatsNote.append(seatsLink);
note.append(
  "Simulation time is the rules step on the server. Frame time is the gap between paints in this tab. ",
  link,
);
panel.append(
  panelMatch,
  panelRestart,
  simTitle,
  simList.list,
  frameTitle,
  frameList.list,
  reset,
  networkTitle,
  networkList,
  networkNote,
  lagNote,
  heavy,
  note,
  seatsNote,
);
// The panel follows the pill in the DOM, so Tab moves from the pill into it.
root.append(banner, matchNotice, dock, panel);
shadow.append(root);

function openPanel(open: boolean) {
  panel.hidden = !open;
  matchNotice.hidden ||= open;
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
let statusListener = (_status: DevStatus) => {};
/** Tell the seats page about each new status. */
export function onStatus(listener: typeof statusListener) {
  statusListener = listener;
  if (status) listener(status);
}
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

function renderMatch() {
  const match = status?.match;
  const text = [matchText(match), match && !match.kept ? match.message : ""].filter(Boolean).join("\n");
  const hidden = !text || matchKey(text) === closedMatch || !panel.hidden || pill.hidden;
  if (matchNotice.hidden !== hidden) matchNotice.hidden = hidden;
  if (matchStatus.textContent !== text) matchStatus.textContent = text;
  if (panelMatch.textContent !== text) panelMatch.textContent = text;
  noticeRestart.hidden = !match?.kept;
  panelRestart.hidden = !status?.keepMatch;
}

function render() {
  renderMatch();
  const frames = meter.summary();
  const sim: Simulation | undefined = status?.simulation;
  const text = pillText(status, online, frames);
  if (pillSim.textContent !== text.sim) pillSim.textContent = text.sim;
  if (pillFrame.textContent !== text.frame) pillFrame.textContent = text.frame;
  if (pillLag.textContent !== text.lag) pillLag.textContent = text.lag;
  if (pillDescription.textContent !== text.description) pillDescription.textContent = text.description;
  pill.classList.toggle("offline", !online);
  pill.classList.toggle("slow", Boolean(text.lag));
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
  const network = trafficText(sim?.traffic);
  while (networkList.children.length > network.rows.length * 2) networkList.lastChild?.remove();
  network.rows.flat().forEach((text, index) => {
    const cell = networkList.children[index] ?? networkList.appendChild(element(index % 2 ? "dd" : "dt"));
    if (cell.textContent !== text) cell.textContent = text;
  });
  if (networkNote.textContent !== network.note) networkNote.textContent = network.note;
  const delay = lagText(status)?.note ?? "";
  if (lagNote.textContent !== delay) lagNote.textContent = delay;
  if (heavyText.textContent !== network.heavy) heavyText.textContent = network.heavy;
  heavy.hidden = !network.heavy;
}

const pageErrors: PageError[] = [];
/** The errors of the frames on the seats page. The key drops a repeat from another frame. */
const frameErrors = new Map<string, PageError & typeof page>();
if (seatsPage)
  addEventListener("message", ({ origin, data }) => {
    const error = origin === location.origin && data?.simwrenError;
    if (!error) return;
    frameErrors.set(JSON.stringify(error), error);
    showBanner();
  });

function showBanner() {
  const texts = status ? bannerTexts(status) : [];
  const now = status;
  const errors = seatsPage
    ? [...frameErrors.values()].filter(error => now && !reloadNeeded(error, now))
    : pageErrors;
  const failed = pageErrorText(errors, status?.watching ?? true);
  if (failed) texts.push(failed);
  banner.hidden = !texts.length;
  const key = JSON.stringify(texts);
  // Rebuild the alert only when a failure changes, so screen readers announce it once.
  if (key === bannerKey) return;
  bannerKey = key;
  bannerBody.replaceChildren(
    ...texts.flatMap(text => [
      element("strong", {}, text.title),
      element("span", { class: "where" }, text.where),
      ...(text.message ? [element("span", { class: "detail" }, text.message)] : []),
      element("span", { class: "detail" }, text.next),
    ]),
  );
}

/** Read the line of an error from the file that this page runs. */
async function sourceLine(url: string, line: number, column: number) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
    const text = response.ok ? (await response.text()).split("\n")[line - 1] : undefined;
    if (!text) return "";
    // A bundled line can be very long. Start near the error.
    const { source: max } = pageErrorLimits;
    const start = text.trim().length > max ? Math.max(0, column - max / 2) : 0;
    return oneLine(text.slice(start), max);
  } catch {
    return "";
  }
}

const seenErrors = new Set<string>();
let reports = Promise.resolve();

async function showAndSend({ url, ...error }: PageError & { url: string }) {
  const source = error.line && (await sourceLine(url, error.line, error.column ?? 1));
  const report: PageError = { ...error, ...(source ? { source } : {}) };
  pageErrors.push(report);
  if (framed) parent.postMessage({ simwrenError: { ...page, ...report } }, location.origin);
  showBanner();
  try {
    await fetch(`${prefix}client-error`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...page, ...report }),
      keepalive: true,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // The host stopped, or the page policy blocks the request. The banner still shows the error.
  }
}

function onPageError(event: Event) {
  if (seenErrors.size >= maxPageErrors) return;
  const error = pageError(event as PageEvent, location.origin);
  if (!error) return;
  const key = JSON.stringify(error);
  if (seenErrors.has(key)) return;
  seenErrors.add(key);
  // One at a time, so the first error stays first.
  reports = reports.then(() => showAndSend(error));
}

// A page policy can block the inline script. Then only later errors arrive.
const early = (window as { simwrenDevErrors?: { events: Event[]; stop(): void } }).simwrenDevErrors;
early?.stop();
for (const event of early?.events ?? []) onPageError(event);
addEventListener("error", onPageError, true);
addEventListener("unhandledrejection", onPageError);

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
    seatsNote.hidden = seatsPage || (next.slots ?? 0) < 2;
    statusListener(next);
    showBanner();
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
if (!framed) document.documentElement.append(host);
