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

export function readDraft(raw: string, key: string): Workspace & { exported: boolean } {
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
  return { project, active: data.active, exported: data.exported };
}

type View = (message: string, recover: boolean, discard: boolean) => void;
const unavailable = "Autosave failed · Use Save project";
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
  let paused = true;
  let generation = 0;
  function show(message: string, recover = false, discard = false) {
    view(message, recover, discard);
  }
  function changed() {
    paused = true;
    pending = undefined;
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
          });
          localStorage.setItem(key, raw);
          expected = raw;
          show(exported ? "Download copy saved locally" : "Draft saved locally");
        } else {
          localStorage.removeItem(key);
          downloaded = false;
          expected = null;
          pending = undefined;
          paused = false;
          show("Draft discarded · Autosave ready");
          discarded?.();
        }
      })
      .catch(() => {
        if (token === generation && queued.get(key) === request) show(unavailable, !!pending, !next);
      })
      .finally(() => {
        if (queued.get(key) === request) queued.delete(key);
      });
  }
  return {
    key,
    hasDraft: () => expected !== null,
    matchesPending: (next: Workspace) =>
      pending?.active === next.active && JSON.stringify(pending.project) === JSON.stringify(next.project),
    check,
    save(next: Workspace, exported = false) {
      if (paused) return;
      downloaded = exported;
      write(next, downloaded);
    },
    select(next: Workspace) {
      if (!paused) write(next, downloaded);
    },
    recover() {
      if (!pending || !paused || !check()) return;
      const next = pending;
      pending = undefined;
      paused = false;
      show("Local draft recovered");
      return next;
    },
    discard(done: () => void) {
      if (paused && expected !== null) write(null, false, done);
    },
  };
}
