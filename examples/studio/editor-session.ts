import type { Level } from "../../src/level3d.ts";
import { projectLevel, readProject } from "../../src/project3d.ts";
import { openDraft, sourceKey } from "./drafts.ts";
import { el, input, notice, fail, same } from "./editor-ui.ts";
import type { join } from "./shared.ts";
import { editLevel, openWorkspace, type Workspace } from "./workspace.ts";

export async function readHosted() {
  const response = await fetch("/project.json", { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load the hosted level.");
  return readProject(await response.text());
}

/** Shared edits go to the host. Only local edits enter the draft and undo stacks. */
export async function editorSession(
  shared: Awaited<ReturnType<typeof join>> | undefined,
  { resetTools, refreshAppearance }: { resetTools(): void; refreshAppearance(): void },
) {
  let workspace = openWorkspace(shared?.project ?? (await readHosted()));
  let hostedKey = shared ? "" : await sourceKey(workspace.project);
  let source = hostedKey;
  let session = 0;
  let edited = false;
  // Undo returned to the work in a paused draft. The next new edit continues that draft.
  let continues = false;
  function connectDraft(key: string) {
    const id = ++session;
    return openDraft(key, (message, recover, discard) => {
      if (shared || id !== session) return;
      el("draft").textContent = (discard && key !== source ? "Imported project · " : "") + message;
      el("recover").hidden = !recover;
      el("discard").hidden = !discard;
    });
  }
  // A tab can reload an imported draft even though the server still serves another project.
  const state = history.state;
  const resume =
    hostedKey &&
    state?.host === hostedKey &&
    typeof state.source === "string" &&
    /^simwren\.studio\.[a-f0-9]{64}$/.test(state.source)
      ? state.source
      : hostedKey;
  let drafts = connectDraft(resume);
  if (drafts.key !== source && !drafts.hasDraft()) switchSource(source);
  function switchSource(key: string) {
    edited = continues = false;
    source = key;
    drafts = connectDraft(key);
    try {
      history.replaceState({ host: hostedKey, source: key }, "");
    } catch {
      /* Reopen the source file to recover. */
    }
  }
  window.addEventListener("storage", event => {
    if (event.key === null || event.key === drafts.key) drafts.check();
  });
  window.addEventListener("pageshow", () => drafts.check());
  let level = projectLevel(workspace.project);
  let revision = 0;
  type Entry = { workspace: Workspace; source: string; edited: boolean; preserveInspector?: boolean };
  const undo: Entry[] = [],
    redo: Entry[] = [];
  function saveEdit(next: Workspace) {
    edited = true;
    drafts.save(next);
  }
  function record(next: Workspace, message: string, key?: string) {
    if (shared) {
      shared.edit(next.project);
      activate(next);
      notice(message);
      return;
    }
    undo.push({ workspace, source, edited });
    if (undo.length > 30) undo.shift();
    redo.length = 0;
    if (key !== undefined) switchSource(key);
    activate(next);
    if (key === undefined) {
      if (continues) drafts.recover();
      continues = false;
      saveEdit(next);
    }
    notice(message);
  }
  function activate(next: Workspace) {
    revision++;
    workspace = next;
    level = projectLevel(next.project, next.active);
  }
  function commit(next: Level, message: string) {
    next.rules?.handlers.forEach(({ on }, i) => {
      if (!next.objects.some(p => same(p, on) && p.role === on.role))
        throw new Error(
          "Rule " +
            (i + 1) +
            " needs the " +
            on.role +
            " at " +
            on.x +
            ", " +
            on.z +
            ". Change its source in Rules first.",
        );
    });
    record(editLevel(workspace, next), message);
  }
  function restore(next: Workspace) {
    activate(next);
    resetTools();
  }
  function restoreHistory(entry: Entry, undone: boolean) {
    const crossProject = source !== entry.source;
    if (crossProject) switchSource(entry.source);
    if (entry.preserveInspector && !crossProject && workspace.active === entry.workspace.active) {
      activate(entry.workspace);
      refreshAppearance();
    } else restore(entry.workspace);
    // Older states lead to the same draft. Redo can pass the point where the user left it.
    const matches = source === drafts.key && drafts.matchesPending(entry.workspace);
    continues = matches || (undone && continues);
    if (matches) edited = false;
    else if (!crossProject || entry.edited) saveEdit(entry.workspace);
  }
  function bindHistory(playing: () => boolean) {
    el("undo").onclick = () => {
      if (shared) return shared.history("undo");
      const prev = undo.pop();
      if (prev) {
        redo.push({ workspace, source, edited, preserveInspector: prev.preserveInspector });
        restoreHistory(prev, true);
        notice("Undone");
      }
    };
    el("redo").onclick = () => {
      if (shared) return shared.history("redo");
      const next = redo.pop();
      if (next) {
        undo.push({ workspace, source, edited, preserveInspector: next.preserveInspector });
        restoreHistory(next, false);
        notice("Redone");
      }
    };
    el("recover").onclick = () => {
      const draft = drafts.recover();
      if (!draft) return;
      undo.push({ workspace, source, edited });
      if (undo.length > 30) undo.shift();
      redo.length = 0;
      source = drafts.key;
      edited = true;
      restore(draft);
      el("undo").focus();
      notice("Draft recovered · Undo to revert");
    };
    el("discard").onclick = () => {
      const current = drafts;
      input("name").focus();
      drafts.discard(() => {
        if (current !== drafts) return;
        const keepEdits = edited;
        if (current.key !== source) switchSource(source);
        if (keepEdits) saveEdit(workspace);
      });
    };
    el("reset").onclick = async () => {
      const current = revision;
      try {
        const hosted = await readHosted();
        const key = await sourceKey(hosted);
        if (playing() || current !== revision) return;
        hostedKey = key;
        record(openWorkspace(hosted), "Hosted project restored", key);
        resetTools();
      } catch (error) {
        if (!playing() && current === revision) fail(error);
      }
    };
  }

  return {
    bindHistory,
    get workspace() {
      return workspace;
    },
    get level() {
      return level;
    },
    get revision() {
      return revision;
    },
    invalidate() {
      return ++revision;
    },
    record,
    commit,
    restore,
    selectLevel(active: string) {
      restore({ project: workspace.project, active });
      edited = true;
      if (!shared) drafts.select(workspace);
    },
    preserveInspector() {
      const entry = undo.at(-1);
      if (entry) entry.preserveInspector = true;
    },
    historyButtons() {
      el<HTMLButtonElement>("undo").disabled = !undo.length;
      el<HTMLButtonElement>("redo").disabled = !redo.length;
      shared?.buttons();
    },
    saveCopy() {
      if (!shared) drafts.save(workspace, true);
    },
  };
}
