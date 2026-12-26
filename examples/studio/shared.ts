import { parseProject, type Project } from "../../src/project3d.ts";

type Selection = { level: string; x?: number; z?: number };
type Person = { name: string; role: "viewer" | "editor"; selection: string };
type Snapshot = Person & {
  people: Person[];
  /** The host process. Another value means that the host restarted. */
  session: string;
  revision: string;
  owner: string;
  project?: Project;
  undo: boolean;
  redo: boolean;
  conflict: boolean;
  superseded: boolean;
  blocked: boolean;
};
type Action = { action: "edit" | "undo" | "redo"; project?: Project; id: string };

class PermanentError extends Error {}

/** Time without progress before a request fails. */
const idle = 5000;
/** The slowest upload to wait for, in bytes per millisecond. Fetch does not report upload progress. */
const slowest = 32;

export async function join(token: string, el: (id: string) => HTMLElement) {
  async function request(base?: string, selection?: Selection, action?: Action) {
    const body = new TextEncoder().encode(JSON.stringify({ base, selection, ...action }));
    const controller = new AbortController();
    const abort = () =>
      controller.abort(new Error("The Studio host did not answer in time. Check the connection and reload."));
    let timer = setTimeout(abort, idle + body.length / slowest);
    try {
      const response = await fetch("/sync", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body,
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status >= 500 || [408, 429].includes(response.status))
          throw new Error("Host unavailable");
        throw new PermanentError(
          response.status === 403 || response.status === 401
            ? "Access denied · Save project and check your invitation"
            : "Sync rejected (" + response.status + ") · Save project and check the host",
        );
      }
      // A large project can take longer than the limit. Fail only if the reply stops.
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let text = "";
      for (let part = await reader?.read(); part?.value; part = await reader?.read()) {
        clearTimeout(timer);
        timer = setTimeout(abort, idle);
        text += decoder.decode(part.value, { stream: true });
      }
      return JSON.parse(text) as Snapshot;
    } finally {
      clearTimeout(timer);
    }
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
  let stopped = false;
  let deferred: Snapshot | undefined;
  bar.hidden = false;
  function buttons() {
    const name = el("name") as HTMLInputElement;
    name.readOnly = viewer || stopped || (!!queue[0] && queue[0].action !== "edit");
    for (const action of ["undo", "redo"] as const) {
      const button = document.getElementById(action) as HTMLButtonElement;
      button.disabled = viewer || stopped || !!deferred || !!queue.length || !!conflict || !state[action];
    }
  }
  /** Start a sentence about changes that an open edit holds back. */
  const waiting = ({ owner }: Snapshot) =>
    owner === state.name ? "Your Undo or Redo is" : "Changes from " + owner + " are";
  function display(snapshot: Snapshot) {
    roster.textContent = snapshot.people
      .map(
        p => (p.name === state.name ? "You (" + p.name + ")" : p.name) + " · " + p.role + " " + p.selection,
      )
      .join("    |    ");
    // A choice or an open edit needs the author now. Only the end of the session is more important.
    status.textContent =
      (stopped && warning) ||
      (conflict
        ? (conflict.session === state.session
            ? "Conflict with " + conflict.owner
            : "The host restarted without your version") + " · Save project to keep a local copy"
        : queue.length
          ? "Local edits pending"
          : deferred
            ? waiting(deferred) + " waiting · Finish your open edit"
            : warning || "Shared · Last edit by " + snapshot.owner);
    latest.hidden = stopped || !conflict;
    replace.hidden = latest.hidden || viewer;
    buttons();
  }
  display(state);
  function enqueue(action: Action["action"], project?: Project) {
    if (stopped) throw new Error(warning);
    if (viewer) throw new Error("Viewer access only. Ask the host for an editor invitation.");
    if (queue[0] && queue[0].action !== "edit") throw new Error("Wait for shared history to update.");
    if (queue.length >= 30) throw new Error("30 edits pending. Reconnect before further edits.");
    warning = "";
    queue.push({ action, project, id: crypto.randomUUID() });
    display(state);
  }
  /** Take the shared project that waited for an open field, dialog or playtest. */
  let catchUp = () => {};
  return {
    /** Return the start of a sentence about changes that still wait, so a download can say what it lacks. */
    catchUp() {
      catchUp();
      return deferred && waiting(deferred);
    },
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
      arrive: () => void,
    ) {
      window.addEventListener("beforeunload", event => {
        if (queue.length || conflict) event.preventDefault();
      });
      const same = (project: Project) => JSON.stringify(project) === JSON.stringify(local());
      catchUp = () => {
        if (!deferred || queue.length || busy()) return;
        state = deferred;
        deferred = undefined;
        restore(parseProject(state.project));
        display(state);
      };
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
      let backoff = 0;
      async function poll() {
        const action = conflict ? undefined : queue[0];
        // A deferred revision only validates reads. Writes still use the
        // revision of the workspace the author actually edited.
        const base = conflict?.revision ?? (action ? state.revision : (deferred?.revision ?? state.revision));
        const pending = conflict;
        try {
          const snapshot = await request(base, selection(), action);
          backoff = 0;
          if (pending !== conflict) return;
          // Tell the editor also if a conflict or an open field holds the new project back.
          if (snapshot.project) arrive();
          if (snapshot.blocked) warning = "History overlaps a later edit. No changes applied.";
          if (conflict) {
            if (snapshot.project) conflict = snapshot;
          } else if (
            // A restarted host has its launch project. This tab can hold the only copy of later work.
            snapshot.session !== state.session ||
            (action?.action === "edit" && snapshot.conflict)
          ) {
            if (action && action.action !== "edit") queue.shift();
            conflict = snapshot;
            deferred = undefined;
          } else {
            if (action) queue.shift();
            if (snapshot.conflict) warning = "Project changed. Retry Undo or Redo.";
            if (action?.action === "edit" && !snapshot.superseded) {
              state = snapshot;
              deferred = undefined;
            } else {
              if (snapshot.project) deferred = snapshot;
              // A history click can race a read. It has no local edits to
              // resolve, and must never offer to replace the remote project.
              if (deferred && queue[0] && queue[0].action !== "edit") {
                queue.shift();
                warning = "Project changed. Retry Undo or Redo.";
              }
              if (deferred && queue.length) {
                conflict = deferred;
                deferred = undefined;
              } else if (deferred) catchUp();
              else state = snapshot;
            }
          }
          // Another author can bring the same project back first.
          if (conflict && snapshot.project && same(snapshot.project)) {
            state = conflict;
            conflict = undefined;
            queue.length = 0;
            warning = "";
          }
          display(snapshot);
        } catch (error) {
          if (error instanceof PermanentError) {
            stopped = true;
            warning = error.message;
            display(state);
          } else {
            backoff = Math.min(30000, backoff ? backoff * 2 : 1000);
            status.textContent = "Offline · Will retry · Save project before leaving";
          }
        } finally {
          if (!stopped) setTimeout(poll, backoff || (queue.length && !conflict ? 100 : 600));
        }
      }
      void poll();
    },
  };
}
