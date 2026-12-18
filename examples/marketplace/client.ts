import { catalogue, search, type Release } from "./catalogue.ts";
import { install, key, plan, source, validate } from "./library.ts";

function required<T>(value: T | null): T {
  if (value === null) throw new Error("Missing marketplace control.");
  return value;
}
const main = required(document.querySelector("main"));
const filter = required(document.querySelector("input"));
const message = required(document.querySelector('[role="status"]'));
function error(e: unknown) {
  message.textContent = e instanceof Error ? e.message : "Cannot access this library. Check site storage.";
}
const visible = new Map<string, () => void>();
function card(initial: Release) {
  const node = required(document.querySelector("template")).content.cloneNode(true) as DocumentFragment;
  const article = required(node.querySelector("article"));
  const select = required(article.querySelector("select"));
  function freshButton(selector: string) {
    const original = required(article.querySelector<HTMLButtonElement>(selector));
    const button = original.cloneNode(false) as HTMLButtonElement;
    button.textContent = original.textContent;
    original.replaceWith(button);
    return button;
  }
  const report = required(article.querySelector("a"));
  const releases = catalogue.filter(r => r.id === initial.id);
  for (const r of releases) select.add(new Option(`Version ${r.version}`, String(r.version)));
  select.value = String(initial.version);
  select.setAttribute("aria-label", `${initial.title} release`);
  required(article.querySelector("h2")).textContent = initial.title;
  function refresh() {
    // Do not transfer a held key or pointer to a different library operation.
    const action = freshButton(".primary");
    const save = freshButton(".save");
    const remove = freshButton(".remove");
    const item = releases.find(r => r.version === Number(select.value)) ?? initial;
    const slot = key(item.id);
    let current: string | null = null;
    let writable = !!navigator.locks;
    try {
      current = localStorage.getItem(slot);
    } catch {
      writable = false;
    }
    const operation = plan(item, current);
    const installed = releases.find(r => source(r) === current);
    required(article.querySelector("small")).textContent = `${item.kind} / Simwren ${item.engine}`;
    required(article.querySelector(".preview")).textContent = item.preview;
    required(article.querySelector(".credit")).textContent = `${item.creator} · ${item.licence}`;
    required(article.querySelector("code")).textContent = item.hash;
    const preview = required(article.querySelector("pre"));
    preview.textContent = item.withdrawn ? "Withdrawn" : "Checking archive…";
    if (!item.withdrawn)
      validate(item, source(item))
        .then(content => {
          if (select.value === String(item.version)) preview.textContent = `${item.file}\n${content}`;
        })
        .catch(e => {
          if (select.value === String(item.version)) {
            preview.textContent = "Unavailable";
            action.disabled = true;
            error(e);
          }
        });
    report.href = `https://github.com/danjdewhurst/simwren/issues/new?${new URLSearchParams({ title: `Asset report: ${item.id}@${item.version}`, body: `SHA-256 ${item.hash}\nFor vulnerabilities use https://github.com/danjdewhurst/simwren/security/advisories/new instead.\nDescribe the issue without private data:\n` })}`;
    const state = !writable
      ? "Enable site storage and Web Locks to edit this library."
      : operation === "Conflict"
        ? "Conflict · Remove unknown copy first."
        : installed
          ? `Local v${installed.version} · ${operation === "Installed" ? "Current selection" : "Replaces local copy"}`
          : "No conflicts";
    required(article.querySelector(".state")).textContent = `${state} · Site storage only. No code runs.`;
    action.textContent = item.withdrawn ? "Withdrawn" : operation;
    action.disabled = !writable || !!item.withdrawn || operation === "Conflict" || operation === "Installed";
    remove.hidden = !writable || current === null;
    save.hidden = operation !== "Installed" || !!item.withdrawn;
    action.onclick = async () => {
      try {
        await navigator.locks.request(slot, () => install(localStorage, item, current));
        message.textContent = `${item.title} v${item.version} installed.`;
        visible.get(slot)?.();
      } catch (e) {
        error(e);
      }
    };
    remove.onclick = async () => {
      try {
        await navigator.locks.request(slot, () => {
          if (localStorage.getItem(slot) !== current)
            throw new Error("Library conflict. Review the installed copy.");
          localStorage.removeItem(slot);
        });
        message.textContent = `${item.title} removed.`;
      } catch (e) {
        error(e);
      }
      visible.get(slot)?.();
    };
    save.onclick = async () => {
      try {
        const content = await validate(item, localStorage.getItem(slot) ?? "");
        const link = document.createElement("a");
        link.download = item.file;
        link.href = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      } catch (e) {
        error(e);
      }
    };
  }
  visible.set(key(initial.id), refresh);
  select.onchange = refresh;
  refresh();
  return article;
}
function render() {
  try {
    const results = new Map(search(filter.value).map(item => [item.id, item]));
    visible.clear();
    main.replaceChildren(...Array.from(results.values(), card));
    message.textContent = results.size ? "" : "No matches. Try a different name or type.";
  } catch (e) {
    error(e);
  }
}
filter.oninput = render;
window.addEventListener("storage", event => {
  if (event.key !== null && !event.key.startsWith(key(""))) return;
  message.textContent = "";
  if (event.key === null) for (const refresh of visible.values()) refresh();
  else visible.get(event.key)?.();
});
render();
