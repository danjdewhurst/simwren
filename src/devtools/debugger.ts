// The replay debugger page of `simwren dev`. It opens a local trace file, reads recorded
// inputs and states through the dev host and replays the trace with the current rules.
// Deployed hosts never serve it. Keep traces private: they hold the full game state.

type Failure = { ok: false; code: string; reason: string; nextStep: string; path?: string };
type Summary = { ok: true; gameId: string; rulesRevision: string; ticks: number; restored?: true };
type Inspected = {
  ok: true;
  tick: number;
  inputs: unknown[] | null;
  expectedState: unknown;
  changes: string[];
};
type Replay =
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
    };

const prefix = "/simwren-dev/";

const style = `
:root { color-scheme: dark; --bg: #12121f; --card: #1c1c30; --line: #34344f; --text: #f1eee6; --muted: #b9b4cc;
  --accent: #ffda76; --changed: #4a3d12; --changed-line: #ffda76; --bad: #5c1a1a; --bad-line: #ff8a7a; --good: #9be7b0; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, sans-serif; }
header, main, nav, .summary, .result { max-width: 1200px; margin: 0 auto; padding: 0 16px; }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 20px; padding-top: 20px; padding-bottom: 12px; }
h1 { margin: 0; font-size: 1.4rem; }
h2 { margin: 0 0 8px; font-size: 1rem; }
button, .open { font: inherit; border-radius: 6px; border: 1px solid var(--line); background: #2a2a44; color: var(--text);
  padding: 6px 12px; cursor: pointer; }
button:disabled { opacity: .5; cursor: default; }
.primary, .open { background: var(--accent); color: #1a1626; border-color: var(--accent); font-weight: 600; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.open input { position: absolute; width: 1px; height: 1px; opacity: 0; }
.open:focus-within { outline: 2px solid #fff; outline-offset: 2px; }
.muted { color: var(--muted); }
.summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.result { margin-top: 12px; }
.result > div { border-radius: 8px; padding: 10px 14px; border: 1px solid var(--line); background: var(--card); }
.result .bad { background: var(--bad); border-color: var(--bad-line); }
.result .good { border-color: var(--good); }
.result code { font-size: .95em; }
nav { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 16px; }
nav input[type=range] { flex: 1 1 240px; accent-color: var(--accent); }
nav input[type=number] { width: 6em; font: inherit; background: var(--card); color: var(--text); border: 1px solid var(--line);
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

/** Use the same path format as replay results, for example $.birds[0].score. */
function childPath(path: string, key: string, array: boolean) {
  if (array) return `${path}[${key}]`;
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

/** Render pretty JSON with one element per line, so a path can mark its own line. */
function jsonLines(value: unknown, marks: Map<string, string>, actual?: { path: string; value: string }) {
  const out: HTMLElement[] = [];
  function line(indent: number, text: string, path: string | undefined) {
    const node = element("span", { class: "line" }, "  ".repeat(indent) + text);
    const mark = path === undefined ? undefined : marks.get(path);
    if (mark && path !== undefined) {
      node.classList.add(mark);
      node.dataset.path = path;
      if (mark === "diverged" && actual?.path === path) {
        node.append(element("span", { class: "actual" }, `← current rules: ${actual.value}`));
      }
    }
    out.push(node);
  }
  function visit(item: unknown, path: string, indent: number, label: string, comma: string) {
    if (item === null || typeof item !== "object") {
      line(indent, label + JSON.stringify(item) + comma, path);
      return;
    }
    const array = Array.isArray(item);
    const keys = Object.keys(item);
    const [open, close] = array ? ["[", "]"] : ["{", "}"];
    if (!keys.length) return line(indent, label + open + close + comma, path);
    line(indent, label + open, path);
    keys.forEach((key, index) => {
      const child = (item as Record<string, unknown>)[key];
      const next = index < keys.length - 1 ? "," : "";
      visit(child, childPath(path, key, array), indent + 1, array ? "" : `${JSON.stringify(key)}: `, next);
    });
    line(indent, close + comma, undefined);
  }
  visit(value, "$", 0, "", "");
  return out;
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
const open = element("label", { class: "open" }, "Open trace…");
const input = element("input", {
  type: "file",
  accept: "application/json,.json",
  "aria-label": "Open a trace file",
});
open.append(input);
const status = element(
  "span",
  { class: "muted", role: "status" },
  "Open a trace saved with playtest --record.",
);
header.append(open, status);

const summary = element("div", { class: "summary", hidden: "" });
const about = element("span");
const replayButton = element("button", { class: "primary", type: "button" }, "Replay with current rules");
summary.append(about, replayButton);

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
const stateBody = element("pre", { tabindex: "0", "aria-label": "Recorded state as JSON" });
const legend = element("div", { class: "legend" });
const changedKey = element("span");
changedKey.append(element("span", { class: "swatch changed" }), "Changed since the previous tick");
const divergedKey = element("span");
divergedKey.append(element("span", { class: "swatch diverged" }), "First field that differs on replay");
legend.append(changedKey, divergedKey);
stateCard.append(stateTitle, stateBody, legend);
main.append(inputsCard, stateCard);

document.body.append(header, summary, result, nav, main);

let ticks = 0;
let current = 0;
let divergence: { tick: number; path: string; actual: string } | undefined;
let pending = 0;

function showFailure(failure: Failure) {
  const box = element("div", { class: "bad" });
  box.append(element("strong", {}, failure.reason), " ", failure.nextStep);
  result.replaceChildren(box);
}

async function show(tick: number) {
  current = Math.max(0, Math.min(ticks, tick));
  slider.value = number.value = String(current);
  position.textContent = `Tick ${current} of ${ticks}`;
  previous.disabled = current === 0;
  next.disabled = current === ticks;
  const ticket = ++pending;
  const data = await request<Inspected>(`tick?n=${current}`);
  if (ticket !== pending) return;
  if (!data.ok) return showFailure(data);

  if (data.inputs === null) {
    inputsBody.replaceChildren(
      element("p", { class: "muted" }, "Tick 0 is the initial state. It has no inputs."),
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

  const marks = new Map(data.changes.map(path => [path, "changed"]));
  const here = divergence?.tick === data.tick ? divergence : undefined;
  if (here) marks.set(here.path, "diverged");
  stateTitle.textContent = data.tick ? `Recorded state after tick ${data.tick}` : "Recorded initial state";
  stateBody.replaceChildren(
    ...jsonLines(data.expectedState, marks, here && { path: here.path, value: here.actual }),
  );
  // Scroll the state panel only, so the result and tick controls stay in view.
  const marked = stateBody.querySelector<HTMLElement>(".diverged");
  if (marked) stateBody.scrollTop = Math.max(0, marked.offsetTop - stateBody.clientHeight / 2);
}

async function replay() {
  replayButton.disabled = true;
  // A failed request has the same fields as a replay failure without a tick.
  const data = (await request<Replay>("replay", "{}")) as Replay;
  replayButton.disabled = false;
  divergence = undefined;
  if (data.ok) {
    const box = element("div", { class: "good" });
    box.append(
      element("strong", {}, `Replay matches all ${data.ticks} ticks.`),
      ` Recorded rules ${data.recordedRulesRevision}, current rules ${data.rulesRevision}.`,
    );
    if (data.note) box.append(" ", data.note);
    result.replaceChildren(box);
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
    );
    result.replaceChildren(box);
    return show(data.tick);
  }
  box.append(element("strong", {}, data.reason), " ", data.nextStep);
  result.replaceChildren(box);
  if (data.tick !== undefined) return show(data.tick);
}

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
  ticks = data.ticks;
  divergence = undefined;
  result.replaceChildren();
  about.textContent = `${data.gameId} · rules ${data.rulesRevision} · ${data.ticks} ticks${data.restored ? " · restored progress" : ""}`;
  slider.max = number.max = String(ticks);
  summary.hidden = nav.hidden = main.hidden = false;
  await show(0);
});

replayButton.addEventListener("click", () => void replay());
previous.addEventListener("click", () => void show(current - 1));
next.addEventListener("click", () => void show(current + 1));
slider.addEventListener("input", () => void show(Number(slider.value)));
number.addEventListener("change", () => {
  const value = Number(number.value);
  void show(Number.isInteger(value) ? value : current);
});

export {};
