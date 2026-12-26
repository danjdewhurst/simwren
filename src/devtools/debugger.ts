// The replay debugger page of `simwren dev`. It opens the current match or a local trace file, reads recorded
// inputs and states through the dev host and replays the trace with the current rules.
// Deployed hosts never serve it. Keep traces private: they hold the full game state.
import {
  changeSummary,
  type DevStatus,
  liveNotes,
  type LiveSummary,
  marks,
  replayNote,
  stateLines,
} from "./model.ts";

type Failure = { ok: false; code: string; reason: string; nextStep: string; path?: string };
type Summary = {
  ok: true;
  trace: string;
  gameId: string;
  rulesRevision: string;
  ticks: number;
  restored?: true;
  startTick?: number;
  keptTick?: number;
};
type Inspected = {
  ok: true;
  tick: number;
  inputs: unknown[] | null;
  expectedState: unknown;
  changes: string[];
  changesTruncated?: true;
};
type Ran = { ran?: { boot: string; generation: number; buildOk: boolean } };
type Replay = Ran &
  (
    | { ok: true; ticks: number; recordedRulesRevision: string; rulesRevision: string; note?: string }
    | {
        ok: false;
        code: string;
        reason: string;
        nextStep: string;
        tick?: number;
        path?: string;
        expected?: unknown;
        actual?: unknown;
        missing?: "expected" | "actual";
        slot?: number | null;
      }
  );

const prefix = "/simwren-dev/";

const style = `
:root { color-scheme: dark; --bg: #12121f; --card: #1c1c30; --line: #34344f; --text: #f1eee6; --muted: #b9b4cc;
  --accent: #ffda76; --changed: #4a3d12; --changed-line: #ffda76; --bad: #5c1a1a; --bad-line: #ff8a7a; --good: #9be7b0; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
header, main, nav, .summary, .result, .notes { max-width: 1200px; margin: 0 auto; padding: 0 16px; }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; padding-top: 20px; padding-bottom: 12px; }
h1 { margin: 0; font-size: 1.4rem; }
h2 { margin: 0 0 8px; font-size: 1rem; }
button, .open { font: inherit; border-radius: 6px; border: 1px solid var(--line); background: #2a2a44; color: var(--text);
  padding: 6px 12px; cursor: pointer; }
button[aria-disabled=true] { opacity: .5; cursor: default; }
.primary { background: var(--accent); color: #1a1626; border-color: var(--accent); font-weight: 600; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.open input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.open:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
.muted { color: var(--muted); }
.summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.result, .notes > div { margin-top: 12px; }
.result > div, .notes > div { border-radius: 8px; padding: 10px 14px; border: 1px solid var(--line); background: var(--card); }
.result .bad { background: var(--bad); border-color: var(--bad-line); }
.result .good { border-color: var(--good); }
.notes p { margin: 0; }
.notes p + p { margin-top: 6px; }
.result code { font-size: .95em; }
td, .result, .notes, code, .build, .changes { overflow-wrap: anywhere; }
.build { color: var(--muted); }
.build.bad { color: #ffb3a8; }
.stale { display: block; margin-top: 6px; color: var(--accent); }
.changes { margin: 0 0 8px; color: var(--muted); font-size: .9em; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.line .glyph { display: inline-block; width: 1.5ch; color: var(--muted); }
.line.changed .glyph { color: var(--changed-line); }
.line.diverged .glyph { color: var(--bad-line); }
nav { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 16px; }
nav input[type=range] { flex: 1 1 240px; accent-color: var(--accent); }
nav input[type=number] { width: 6em; font: inherit; background: var(--card); color: var(--text); border: 1px solid #8a86a3;
  border-radius: 6px; padding: 5px 8px; }
main { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: 16px; margin-top: 16px; padding-bottom: 32px; }
@media (max-width: 760px) { main { grid-template-columns: minmax(0, 1fr); } }
section.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; min-width: 0; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { color: var(--muted); font-weight: normal; width: 4.5em; }
pre { position: relative; margin: 0; overflow: auto; font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; max-height: 70vh; }
.line { display: block; padding: 0 4px; border-left: 3px solid transparent; }
.line.changed { background: var(--changed); border-left-color: var(--changed-line); }
.line.diverged { background: var(--bad); border-left-color: var(--bad-line); }
.line .actual { color: #ffd6cf; margin-left: 1.5em; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-top: 8px; color: var(--muted); font-size: .9em; }
.swatch { display: inline-block; width: .9em; height: .9em; margin-right: 6px; vertical-align: -1px; border-left: 3px solid; }
.swatch.changed { background: var(--changed); border-color: var(--changed-line); }
.swatch.diverged { background: var(--bad); border-color: var(--bad-line); }
[hidden] { display: none !important; }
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

/** Render the state lines. Each marked line has a glyph and hidden text, not only a colour. */
function jsonLines(
  value: unknown,
  marked: Map<string, "changed" | "diverged">,
  actual?: { path: string; value: string },
) {
  return stateLines(value, marked, actual).map(entry => {
    const node = element("span", { class: "line" });
    const mark = entry.mark ? marks[entry.mark] : undefined;
    node.append(element("span", { class: "glyph", "aria-hidden": "true" }, mark?.glyph ?? ""), entry.text);
    if (entry.mark && entry.path !== undefined) {
      node.classList.add(entry.mark);
      node.dataset.path = entry.path;
      if (entry.actual !== undefined) {
        node.append(element("span", { class: "actual" }, `← current rules: ${entry.actual}`));
      }
      node.append(element("span", { class: "visually-hidden" }, ` (${mark?.label})`));
    }
    return node;
  });
}

async function request<T>(path: string, body?: string): Promise<T | Failure> {
  try {
    const response = await fetch(prefix + path, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body,
    });
    return (await response.json()) as T | Failure;
  } catch {
    return {
      ok: false,
      code: "offline",
      reason: "The dev server did not answer.",
      nextStep: "Start simwren dev again, then reload this page.",
    };
  }
}

const sheet = element("style", {}, style);
document.head.append(sheet);

const header = element("header");
header.append(element("h1", {}, "Replay debugger"));
const live = element("button", { class: "primary", type: "button" }, "Open the current match");
// The input sits inside its label, so its name is the visible text.
const open = element("label", { class: "open" }, "Open trace…");
const input = element("input", { type: "file", accept: "application/json,.json" });
open.append(input);
const status = element(
  "span",
  { class: "muted", role: "status" },
  "Open the match in the game page, or a trace saved with playtest --record.",
);
const buildState = element("span", { class: "build", role: "status" }, "Connecting to dev…");
header.append(live, open, status, buildState);

const summary = element("div", { class: "summary", hidden: "" });
const about = element("span");
const replayButton = element("button", { class: "primary", type: "button" }, "Replay with current rules");
summary.append(about, replayButton);

/** Facts about the recording of a live match. They stay while its trace is open. */
const recording = element("div", { class: "notes", "aria-live": "polite" });
const result = element("div", { class: "result", "aria-live": "polite" });

const nav = element("nav", { hidden: "", "aria-label": "Tick" });
const previous = element("button", { type: "button", "aria-label": "Previous tick" }, "◀");
const slider = element("input", { type: "range", min: "0", max: "0", value: "0", "aria-label": "Tick" });
const number = element("input", {
  type: "number",
  min: "0",
  max: "0",
  value: "0",
  "aria-label": "Tick number",
});
const next = element("button", { type: "button", "aria-label": "Next tick" }, "▶");
const position = element("span", { class: "muted" });
nav.append(previous, slider, number, next, position);

const main = element("main", { hidden: "" });
const inputsCard = element("section", { class: "card", "aria-labelledby": "inputs-title" });
inputsCard.append(element("h2", { id: "inputs-title" }, "Inputs"));
const inputsBody = element("div");
inputsCard.append(inputsBody);
const stateCard = element("section", { class: "card", "aria-labelledby": "state-title" });
const stateTitle = element("h2", { id: "state-title" }, "Recorded state");
const changes = element("p", { class: "changes" });
const stateBody = element("pre", { tabindex: "0", role: "region", "aria-labelledby": "state-title" });
const legend = element("div", { class: "legend" });
const changedKey = element("span");
changedKey.append(
  element("span", { class: "swatch changed", "aria-hidden": "true" }),
  `${marks.changed.glyph} Changed since the previous tick`,
);
const divergedKey = element("span");
divergedKey.append(
  element("span", { class: "swatch diverged", "aria-hidden": "true" }),
  `${marks.diverged.glyph} First field that differs on replay`,
);
legend.append(changedKey, divergedKey);
stateCard.append(stateTitle, changes, stateBody, legend);
main.append(inputsCard, stateCard);

document.body.append(header, summary, recording, result, nav, main);

let trace = "";
let ticks = 0;
/** The match tick of tick 0. Only a long live match and a kept one start later than 0. */
let startTick = 0;
let current = 0;
let divergence: { tick: number; path: string; actual: string } | undefined;
let pending = 0;
/** The result box shows a request failure that a later success clears. */
let failureShown = false;
let dev: DevStatus | undefined;
/** The build that ran the last replay, to mark its result stale after a reload or a restart. */
let replayed: { boot: string; generation: number; buildOk: boolean; note: HTMLElement } | undefined;

/** Keep focus on a button that has nothing to do. A disabled button would drop focus to the page. */
function enable(button: HTMLButtonElement, enabled: boolean) {
  button.setAttribute("aria-disabled", String(!enabled));
}
const enabled = (button: HTMLButtonElement) => button.getAttribute("aria-disabled") !== "true";

function showFailure(failure: Failure) {
  // A host without a recording is no error.
  const box = element("div", { class: failure.code === "recording" ? "" : "bad" });
  box.append(element("strong", {}, failure.reason), " ", failure.nextStep);
  result.replaceChildren(box);
  failureShown = true;
}

function showResult(box: HTMLElement) {
  result.replaceChildren(box);
  failureShown = false;
}

function updateReplayNote() {
  if (!replayed || !dev) return;
  const text = replayNote(replayed, dev);
  if (replayed.note.textContent !== text) replayed.note.textContent = text;
}

function showBuild(next: DevStatus) {
  dev = next;
  const build = next.build;
  const text = next.building
    ? `Building attempt ${next.attempt}… Build ${next.generation} runs.`
    : build.ok
      ? `Build ${next.generation} runs.`
      : `Build failed: ${build.reason} Build ${next.generation} keeps running.`;
  buildState.classList.toggle("bad", !build.ok && !next.building);
  if (buildState.textContent !== text) buildState.textContent = text;
  updateReplayNote();
}

let retry = 250;
function connect() {
  const socket = new WebSocket(
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${prefix}events`,
  );
  socket.addEventListener("message", event => {
    const message = JSON.parse(String(event.data)) as { type: string };
    retry = 250;
    if (message.type === "status") showBuild(message as unknown as DevStatus);
  });
  socket.addEventListener("close", () => {
    buildState.textContent = "The dev server did not answer. Retrying…";
    buildState.classList.add("bad");
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 5000);
  });
}
connect();

function showPosition(tick: number) {
  position.textContent = `Tick ${tick} of ${ticks}${startTick ? ` · match tick ${startTick + tick}` : ""}`;
}

async function show(tick: number) {
  current = Math.max(0, Math.min(ticks, tick));
  slider.value = number.value = String(current);
  showPosition(current);
  enable(previous, current > 0);
  enable(next, current < ticks);
  const ticket = ++pending;
  const data = await request<Inspected>(`tick?trace=${encodeURIComponent(trace)}&n=${current}`);
  if (ticket !== pending) return;
  if (!data.ok) return showFailure(data);
  if (failureShown) {
    result.replaceChildren();
    failureShown = false;
  }

  if (data.inputs === null) {
    inputsBody.replaceChildren(
      element(
        "p",
        { class: "muted" },
        startTick
          ? `Tick 0 is the state after match tick ${startTick}. It has no inputs.`
          : "Tick 0 is the initial state. It has no inputs.",
      ),
    );
  } else {
    const table = element("table");
    data.inputs.forEach((command, slot) => {
      const row = element("tr");
      row.append(
        element("th", { scope: "row" }, `Slot ${slot}`),
        element("td", {}, command === null ? "null · no new command" : JSON.stringify(command)),
      );
      table.append(row);
    });
    inputsBody.replaceChildren(table);
  }

  const marked = new Map<string, "changed" | "diverged">(data.changes.map(path => [path, "changed"]));
  const here = divergence?.tick === data.tick ? divergence : undefined;
  if (here) marked.set(here.path, "diverged");
  stateTitle.textContent = data.tick ? `Recorded state after tick ${data.tick}` : "Recorded initial state";
  changes.textContent = data.tick ? changeSummary(data.changes, data.changesTruncated) : "";
  stateBody.replaceChildren(
    ...jsonLines(data.expectedState, marked, here && { path: here.path, value: here.actual }),
  );
  // Scroll the state panel only, so the result and tick controls stay in view.
  const line = stateBody.querySelector<HTMLElement>(".diverged");
  if (line) stateBody.scrollTop = Math.max(0, line.offsetTop - stateBody.clientHeight / 2);
}

let replaying = false;
async function replay() {
  if (replaying || !trace) return;
  replaying = true;
  enable(replayButton, false);
  const asked = trace;
  // A failed request has the same fields as a replay failure without a tick.
  const data = (await request<Replay>("replay", JSON.stringify({ trace }))) as Replay;
  replaying = false;
  enable(replayButton, true);
  // The result belongs to the trace it replayed. Another one can be open by now.
  if (asked !== trace) return;
  divergence = undefined;
  const note = element("span", { class: "stale" });
  replayed = data.ran ? { ...data.ran, note } : undefined;
  if (data.ok) {
    const box = element("div", { class: "good" });
    box.append(
      element("strong", {}, `Replay matches all ${data.ticks} ticks.`),
      ` Recorded rules ${data.recordedRulesRevision}, current rules ${data.rulesRevision}.`,
    );
    if (data.note) box.append(" ", data.note);
    box.append(note);
    showResult(box);
    updateReplayNote();
    return show(current);
  }
  const box = element("div", { class: "bad" });
  if ("path" in data && data.path !== undefined && data.tick !== undefined) {
    const actual = data.missing === "actual" ? "absent" : JSON.stringify(data.actual);
    const expected = data.missing === "expected" ? "absent" : JSON.stringify(data.expected);
    divergence = { tick: data.tick, path: data.path, actual };
    const go = element("button", { type: "button" }, `Show tick ${data.tick}`);
    go.addEventListener("click", () => void show(data.tick ?? 0));
    box.append(
      element("strong", {}, `First divergence at tick ${data.tick}`),
      " · ",
      element("code", {}, data.path),
      ` · recorded ${expected} · current rules ${actual}. `,
      go,
      note,
    );
    showResult(box);
    updateReplayNote();
    return show(data.tick);
  }
  box.append(element("strong", {}, data.reason), " ", data.nextStep, note);
  showResult(box);
  if (!data.ran) failureShown = true;
  updateReplayNote();
  if (data.tick !== undefined) return show(data.tick);
}

/** Show a trace that the host opened. */
function view(data: Summary, notes: string[], tick: number) {
  trace = data.trace;
  ticks = data.ticks;
  startTick = data.startTick ?? 0;
  divergence = undefined;
  replayed = undefined;
  showResult(element("div", { hidden: "" }));
  const box = element("div");
  box.append(...notes.map(note => element("p", {}, note)));
  recording.replaceChildren(...(notes.length ? [box] : []));
  about.textContent = `${data.gameId} · rules ${data.rulesRevision} · ${data.ticks} ticks${data.restored ? " · restored progress" : ""}`;
  slider.max = number.max = String(ticks);
  summary.hidden = nav.hidden = main.hidden = false;
  return show(tick);
}

live.addEventListener("click", async () => {
  if (!enabled(live)) return;
  enable(live, false);
  const data = await request<Summary & LiveSummary>("live", "{}");
  enable(live, true);
  if (!data.ok) return showFailure(data);
  status.textContent = `Opened the current match up to tick ${data.startTick + data.ticks}.`;
  // The defect that the author just saw is near the end.
  await view(data, liveNotes(data), data.ticks);
});

input.addEventListener("change", async () => {
  const file = input.files?.[0];
  if (!file) return;
  status.textContent = `Opening ${file.name}…`;
  const data = await request<Summary>("trace", await file.text());
  input.value = "";
  if (!data.ok) {
    status.textContent = `Could not open ${file.name}.`;
    return showFailure(data);
  }
  status.textContent = `Opened ${file.name}.`;
  await view(data, [], 0);
});

replayButton.addEventListener("click", () => {
  if (enabled(replayButton)) void replay();
});
previous.addEventListener("click", () => {
  if (enabled(previous)) void show(current - 1);
});
next.addEventListener("click", () => {
  if (enabled(next)) void show(current + 1);
});
// Dragging the slider fires many events. Ask for the tick once the slider rests.
let sliding: ReturnType<typeof setTimeout> | undefined;
slider.addEventListener("input", () => {
  showPosition(Number(slider.value));
  clearTimeout(sliding);
  sliding = setTimeout(() => void show(Number(slider.value)), 60);
});
number.addEventListener("change", () => {
  const value = Number(number.value);
  void show(Number.isInteger(value) ? value : current);
});
