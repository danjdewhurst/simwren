import { parseProject, type Project } from "../../src/project3d.ts";

type Selection = { level: string; x?: number; z?: number };
type Person = { name: string; role: "viewer" | "editor"; selection: string };
type Snapshot = Person & {
  people: Person[];
  revision: string;
  owner: string;
  project?: Project;
  undo: boolean;
  redo: boolean;
  conflict: boolean;
  blocked: boolean;
};
type Action = { action: "edit" | "undo" | "redo"; project?: Project; id: string };

export async function join(token: string, el: (id: string) => HTMLElement) {
  async function request(base?: string, selection?: Selection, action?: Action) {
    const response = await fetch("/sync", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ base, selection, ...action }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Cannot join shared Studio. Check the host and invitation.");
    return (await response.json()) as Snapshot;
  }
  let state = await request();
  const viewer = state.role === "viewer";
  const bar = el("shared");
  const status = el("sync");
  const roster = el("authors");
  const latest = el("latest");
  const replace = el("replace");
  const queue: Action[] = [];
  let conflict: Snapshot | undefined;
  let warning = "";
  bar.hidden = false;
  function buttons() {
    for (const action of ["undo", "redo"] as const) {
      const button = document.getElementById(action) as HTMLButtonElement;
      button.disabled = viewer || !!queue.length || !!conflict || !state[action];
    }
  }
  function display(snapshot: Snapshot) {
    roster.textContent = snapshot.people
      .map(
        p => (p.name === state.name ? "You (" + p.name + ")" : p.name) + " · " + p.role + " " + p.selection,
      )
      .join("    |    ");
    status.textContent =
      warning ||
      (conflict
        ? "Conflict with " + conflict.owner + " · Save project to keep a local copy"
        : queue.length
          ? "Local edits pending"
          : "Shared · Last edit by " + snapshot.owner);
    latest.hidden = replace.hidden = !conflict;
    buttons();
  }
  display(state);
  function enqueue(action: Action["action"], project?: Project) {
    if (viewer) throw new Error("Viewer access only. Ask the host for an editor invitation.");
    if (queue[0] && queue[0].action !== "edit") throw new Error("Wait for shared history to update.");
    if (queue.length >= 30) throw new Error("30 edits pending. Reconnect before further edits.");
    warning = "";
    queue.push({ action, project, id: crypto.randomUUID() });
    display(state);
  }
  return {
    project: parseProject(state.project),
    viewer,
    buttons,
    edit: (project: Project) => enqueue("edit", project),
    history: (action: "undo" | "redo") => enqueue(action),
    start(
      selection: () => Selection,
      busy: () => boolean,
      restore: (project: Project) => void,
      local: () => Project,
    ) {
      window.addEventListener("beforeunload", event => {
        if (queue.length) event.preventDefault();
      });
      latest.onclick = () => {
        if (!conflict) return;
        state = conflict;
        conflict = undefined;
        queue.length = 0;
        warning = "";
        restore(parseProject(state.project));
        display(state);
      };
      replace.onclick = () => {
        if (
          !conflict ||
          !confirm(
            "Replace the entire shared project, including " +
              conflict.owner +
              "'s changes, with your local copy?",
          )
        )
          return;
        state = conflict;
        conflict = undefined;
        queue.length = 0;
        enqueue("edit", local());
      };
      async function poll() {
        const action = conflict ? undefined : queue[0];
        const base = conflict?.revision ?? state.revision;
        const pending = conflict;
        try {
          const snapshot = await request(base, selection(), action);
          if (pending !== conflict) return;
          if (snapshot.blocked) warning = "History overlaps a later edit. No changes applied.";
          if (conflict && snapshot.project) conflict = snapshot;
          if (snapshot.conflict && action?.action === "edit") conflict = snapshot;
          else if (!conflict) {
            if (action) queue.shift();
            if (snapshot.conflict) warning = "Project changed. Retry Undo or Redo.";
            // A local edit may have arrived during a read. Retain its original base.
            if (action || (!queue.length && !busy())) {
              state = snapshot;
              if (snapshot.project && action?.action !== "edit") restore(parseProject(snapshot.project));
            }
          }
          display(snapshot);
        } catch {
          status.textContent = "Offline · Will retry · Save project before leaving";
        } finally {
          setTimeout(poll, queue.length && !conflict ? 100 : 600);
        }
      }
      void poll();
    },
  };
}
