import { parseProject, type Project } from "../../src/project3d.ts";
import type { Workspace } from "./workspace.ts";

const prefix = "simwren.studio.";
export async function sourceKey(project: Project) {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(project));
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return prefix + Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
  } catch {
    return "";
  }
}

export function readDraft(raw: string, key: string): Workspace & { exported: boolean; saved?: number } {
  const data = JSON.parse(raw);
  if (
    data?.version !== 1 ||
    data.key !== key ||
    typeof data.exported !== "boolean" ||
    typeof data.id !== "string"
  )
    throw new Error("Invalid Studio draft");
  const project = parseProject(data.project);
  if (!project.levels.some(level => level.id === data.active)) throw new Error("Unknown draft level");
  const { active, exported, saved } = data;
  // Drafts from older versions have no time.
  return { project, active, exported, ...(Number.isSafeInteger(saved) && { saved }) };
}

/** Remove another stored draft, unless a tab wrote a new revision after this one was read. */
export async function discardStored(key: string, raw: string) {
  return navigator.locks.request(key, () => {
    if (localStorage.getItem(key) !== raw) return false;
    localStorage.removeItem(key);
    return true;
  });
}

/** Every draft of this browser profile and origin, including the ones of other source files. */
export function storedDrafts() {
  try {
    return Object.keys(localStorage).filter(key => /^simwren\.studio\.[a-f0-9]{64}$/.test(key));
  } catch {
    return [];
  }
}

type View = (message: string, recover: boolean, discard: boolean) => void;
const unavailable = "Autosave failed · Use Save project";
const full = "Autosave failed · Browser storage is full · Use Save project";
const conflict = "Draft changed in another tab · Save project before reload";

// A reopened source supersedes any queued request from its previous session in this tab.
// Other tabs still compare the storage revision under the same origin-wide Web Lock.
const queued = new Map<string, symbol>();

// Each open owns its observed revision. Never adopt another writer's revision on retry.
export function openDraft(key: string, view: View) {
  queued.delete(key);
  let downloaded = false;
  let expected: string | null = null;
  let pending: Workspace | undefined;
  // The project in the stored draft, once this tab wrote or recovered it.
  let stored: Project | undefined;
  let paused = true;
  let generation = 0;
  let failed: (() => void) | undefined;
  function show(message: string, recover = false, discard = false) {
    view(message, recover, discard);
  }
  function changed() {
    paused = true;
    pending = stored = failed = undefined;
    generation++;
    show(conflict);
  }
  function check() {
    try {
      if (localStorage.getItem(key) === expected) return true;
      changed();
    } catch {
      show(unavailable);
    }
  }
  try {
    if (!key || !navigator.locks) throw new Error("No safe storage");
    expected = localStorage.getItem(key);
    if (expected === null) {
      paused = false;
      show("Autosave ready");
    } else {
      try {
        const { project, active, exported } = readDraft(expected, key);
        downloaded = exported;
        pending = { project, active };
        show(exported ? "Download copy · Autosave paused" : "Local draft · Autosave paused", true, true);
      } catch {
        show("Unreadable draft · Autosave paused", false, true);
      }
    }
  } catch {
    show(unavailable);
  }

  function write(next: Workspace | null, exported = false, discarded?: () => void) {
    const token = ++generation;
    const request = Symbol();
    queued.set(key, request);
    failed = undefined;
    show(next ? "Saving draft…" : "Discarding draft…");
    void navigator.locks
      .request(key, () => {
        if (token !== generation || queued.get(key) !== request) return;
        if (localStorage.getItem(key) !== expected) return changed();
        if (next) {
          const raw = JSON.stringify({
            version: 1,
            key,
            id: crypto.randomUUID(),
            project: next.project,
            active: next.active,
            exported,
            saved: Date.now(),
          });
          localStorage.setItem(key, raw);
          expected = raw;
          stored = next.project;
          show(exported ? "Download copy saved locally" : "Draft saved locally");
        } else {
          localStorage.removeItem(key);
          downloaded = false;
          expected = null;
          pending = stored = undefined;
          paused = false;
          show("Draft discarded · Autosave ready");
          discarded?.();
        }
      })
      .catch(error => {
        if (token !== generation || queued.get(key) !== request) return;
        if (next) failed = () => write(next, exported);
        const quota = error instanceof DOMException && error.name === "QuotaExceededError";
        const others = storedDrafts().some(other => other !== key);
        show(quota ? full + (others ? " or discard other drafts" : "") : unavailable, !!pending, !next);
      })
      .finally(() => {
        if (queued.get(key) === request) queued.delete(key);
      });
  }
  /** Compare the work only. Another active level leads to the same draft. */
  const matchesPending = (project: Project) =>
    !!pending && JSON.stringify(pending.project) === JSON.stringify(project);
  return {
    key,
    hasDraft: () => expected !== null,
    matchesPending,
    /** True if a reload can bring this work back from the stored draft. */
    holds: (project: Project) => project === stored || matchesPending(project),
    check,
    save(next: Workspace, exported = false) {
      if (paused) return;
      downloaded = exported;
      write(next, downloaded);
    },
    /** Repeat the last save if it failed. */
    retry: () => failed?.(),
    select(next: Workspace) {
      if (!paused) write(next, downloaded);
    },
    recover() {
      if (!pending || !paused || !check()) return;
      const next = pending;
      pending = undefined;
      stored = next.project;
      paused = false;
      show("Local draft recovered");
      return next;
    },
    discard(done: () => void) {
      if (paused && expected !== null) write(null, false, done);
    },
  };
}
