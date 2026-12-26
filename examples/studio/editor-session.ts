import type { Level } from "../../src/level3d.ts";
import { projectLevel, readProject } from "../../src/project3d.ts";
import { discardStored, openDraft, readDraft, sourceKey, storedDrafts } from "./drafts.ts";
import { el, input, notice, fail, same } from "./editor-ui.ts";
import type { join } from "./shared.ts";
import { missingSource } from "./transform.ts";
import { editLevel, openWorkspace, type Workspace } from "./workspace.ts";

async function fetchHosted() {
  const response = await fetch("/project.json", { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load the hosted level.");
  return readProject(await response.text());
}

/** The shared host cannot take the edit now. The edit itself can be valid. */
export class SubmitError extends Error {}

/** Shared edits go to the host. Only local edits enter the draft and undo stacks. */
export async function editorSession(
  shared: Awaited<ReturnType<typeof join>> | undefined,
  { resetTools, refreshAppearance }: { resetTools(): void; refreshAppearance(): void },
) {
  // The text of the project that Join hosted match opens, or undefined until it arrives.
  let hosted: string | undefined;
  async function readHosted() {
    const project = await fetchHosted();
    hosted = JSON.stringify(project);
    return project;
  }
  function showHosted() {
    el("notHosted").hidden = hosted === undefined || hosted === JSON.stringify(workspace.project);
  }
  let workspace = openWorkspace(shared?.project ?? (await readHosted()));
  // Only the message needs it in a shared session.
  if (shared) readHosted().then(showHosted, () => {});
  let hostedKey = shared ? "" : await sourceKey(workspace.project);
  let source = hostedKey;
  let edited = false;
  // Undo returned to the work in a paused draft. The next new edit continues that draft.
  let continues = false;
  // These projects came from the host or a file. A download proves nothing, because the browser does not
  // say if the author cancelled it.
  const filed = new WeakSet([workspace.project]);
  let session = 0;
  let drafts!: ReturnType<typeof openDraft>;
  let state = { message: "", recover: false, discard: false };
  function connectDraft(key: string) {
    const id = ++session;
    let ready = false;
    const next = openDraft(key, (message, recover, discard) => {
      if (id !== session) return;
      state = { message, recover, discard };
      if (ready) showDraft();
    });
    ready = true;
    drafts = next;
    showDraft();
  }
  /** True if a closed tab would lose the work on screen. */
  const unsaved = () => !filed.has(workspace.project) && !drafts.holds(workspace.project);
  const otherDrafts = () => storedDrafts().filter(key => key !== drafts.key);
  function showDraft() {
    if (shared) return;
    const { message, recover, discard } = state;
    el("draft").textContent =
      discard && unsaved()
        ? "Edits not stored · " +
          (recover ? "Recover or discard the older draft" : "Discard the unreadable draft")
        : (discard && drafts.key !== source ? "Imported project · " : "") + message;
    el("recover").hidden = !recover;
    el("discard").hidden = !discard;
    const others = otherDrafts().length;
    el("otherDrafts").hidden = !others;
    el("otherDrafts").textContent = "Other drafts · " + others;
  }
  /** The draft on offer can belong to another project than the one on screen. */
  function connect(project: string, draft: string) {
    edited = continues = false;
    source = project;
    connectDraft(draft);
    if (draft !== project && !drafts.hasDraft()) connectDraft(project);
    try {
      history.replaceState({ host: hostedKey, source: drafts.key }, "");
    } catch {
      /* Reopen the source file to recover. */
    }
  }
  // A tab can reload an imported draft even though the server still serves another project.
  const last = history.state;
  const resume =
    hostedKey && last?.host === hostedKey && storedDrafts().includes(last.source) ? last.source : hostedKey;
  connect(source, resume);
  window.addEventListener("storage", event => {
    if (event.key === null || event.key === drafts.key) drafts.check();
    showDraft();
  });
  window.addEventListener("pageshow", () => drafts.check());
  window.addEventListener("beforeunload", event => {
    if (!shared && unsaved()) event.preventDefault();
  });
  let level = projectLevel(workspace.project);
  let revision = 0;
  type Entry = {
    workspace: Workspace;
    source: string;
    draft: string;
    edited: boolean;
    /** The step opened, restored or recovered a project. It did not edit the one before it. */
    replaced?: boolean;
    preserveInspector?: boolean;
  };
  const undo: Entry[] = [],
    redo: Entry[] = [];
  const here = (): Entry => ({ workspace, source, draft: drafts.key, edited });
  /** Remember the workspace before a new step. */
  function remember(replaced: boolean, entry = here()) {
    undo.push({ ...entry, replaced });
    if (undo.length > 30) undo.shift();
    redo.length = 0;
  }
  function saveEdit(next: Workspace) {
    edited = true;
    drafts.save(next);
  }
  function record(next: Workspace, message: string, key?: string) {
    if (shared) {
      try {
        shared.edit(next.project);
      } catch (cause) {
        throw new SubmitError(cause instanceof Error ? cause.message : "Could not share this edit.", {
          cause,
        });
      }
      activate(next);
      notice(message);
      return;
    }
    remember(key !== undefined);
    if (key !== undefined) {
      filed.add(next.project);
      connect(key, key);
    }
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
    showHosted();
    showDraft();
  }
  function commit(next: Level, message: string) {
    next.rules?.handlers.forEach(({ on }, i) => {
      if ("x" in on && !next.objects.some(p => same(p, on) && p.role === on.role)) throw missingSource(i, on);
    });
    record(editLevel(workspace, next), message);
  }
  function restore(next: Workspace) {
    activate(next);
    resetTools();
  }
  /** True if the step leaves the open fields of the Inspector alone. */
  const keepsFields = (entry: Entry) =>
    !!entry.preserveInspector && source === entry.source && workspace.active === entry.workspace.active;
  function restoreHistory(entry: Entry, undone: boolean) {
    const keep = keepsFields(entry);
    // Redo leaves the work in the paused draft through one of its own edits.
    const resumes = !undone && !entry.replaced && continues && drafts.matchesPending(workspace.project);
    // Never save over the draft that the step brought in or left. Offer it again.
    // Edits to another project than the one on offer go to their own draft.
    if (entry.replaced) connect(entry.source, entry.edited ? entry.source : entry.draft);
    if (keep) {
      activate(entry.workspace);
      refreshAppearance();
    } else restore(entry.workspace);
    if (source === drafts.key && drafts.matchesPending(entry.workspace.project)) {
      continues = true;
      edited = false;
      return;
    }
    if (resumes) drafts.recover();
    // The older and newer states of one project lead to the same draft.
    if (!entry.replaced || entry.edited) saveEdit(entry.workspace);
  }
  /** Open the draft as a step that Undo reverses. */
  function recoverDraft(open?: string) {
    const from = here();
    if (open !== undefined) connect(source, open);
    const draft = drafts.recover();
    if (!draft) return;
    remember(true, from);
    source = drafts.key;
    edited = true;
    restore(draft);
    el("undo").focus();
    notice("Draft recovered · Undo to revert");
  }
  function bindHistory(playing: () => boolean) {
    el("undo").onclick = () => {
      if (shared) return shared.history("undo");
      const prev = undo.pop();
      if (prev) {
        redo.push({ ...prev, ...here() });
        restoreHistory(prev, true);
        notice("Undone");
      }
    };
    el("redo").onclick = () => {
      if (shared) return shared.history("redo");
      const next = redo.pop();
      if (next) {
        undo.push({ ...next, ...here() });
        restoreHistory(next, false);
        notice("Redone");
      }
    };
    el("recover").onclick = () => recoverDraft();
    el("discard").onclick = () => {
      const current = drafts;
      input("name").focus();
      drafts.discard(() => {
        if (current !== drafts) return;
        const keepEdits = edited;
        if (current.key !== source) connect(source, source);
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

  /** List the drafts that the open project does not lead to. */
  function listDrafts() {
    const dialog = el<HTMLDialogElement>("draftList");
    const list = dialog.querySelector("ul");
    if (!list) throw new Error("Missing draft list");
    const button = (text: string, act: () => void) => {
      const node = document.createElement("button");
      node.textContent = text;
      node.onclick = act;
      return node;
    };
    const stale = () =>
      notice("Another tab changed or removed that draft. Check the list before you try again.", true);
    const rows = otherDrafts().flatMap(key => {
      const raw = localStorage.getItem(key);
      if (raw === null) return [];
      let draft: ReturnType<typeof readDraft> | undefined;
      try {
        draft = readDraft(raw, key);
      } catch {
        /* Offer discard only. */
      }
      const row = document.createElement("li");
      const text = document.createElement("span");
      const name = draft ? projectLevel(draft.project).name : "Unreadable draft";
      const size = Math.max(1, Math.round(raw.length / 1024)) + " KB";
      text.textContent = [
        name,
        ...(draft ? [draft.exported ? "Download started" : "Not downloaded"] : []),
        ...(draft?.saved ? [new Date(draft.saved).toLocaleString()] : []),
        size,
      ].join(" · ");
      row.append(text);
      if (draft)
        row.append(
          button("Recover", () => {
            if (localStorage.getItem(key) !== raw) {
              stale();
              return listDrafts();
            }
            dialog.close();
            recoverDraft(key);
          }),
        );
      row.append(
        button("Discard", async () => {
          const reason = !draft
            ? "Studio cannot read it, but it can hold your work."
            : draft.exported
              ? "Check first that you have the downloaded file."
              : "You did not download this draft.";
          if (!confirm("Discard “" + name + "”? " + reason)) return;
          try {
            if (!(await discardStored(key, raw))) stale();
          } catch (error) {
            fail(error);
          }
          // Free space can let a failed save through.
          drafts.retry();
          showDraft();
          listDrafts();
        }),
      );
      return [{ row, saved: draft?.saved ?? 0 }];
    });
    list.replaceChildren(...rows.sort((a, b) => b.saved - a.saved).map(({ row }) => row));
    if (!rows.length) dialog.close();
    else if (!dialog.open) dialog.showModal();
  }

  return {
    bindHistory,
    listDrafts,
    readHosted: () => readHosted().finally(showHosted),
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
    /** Shared history waits for the open fields, so only a local step can replace them. */
    replacesFields(action: "undo" | "redo") {
      const entry = (action === "undo" ? undo : redo).at(-1);
      return !shared && !!entry && !keepsFields(entry);
    },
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
