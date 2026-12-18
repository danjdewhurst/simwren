import type { Level } from "../../src/level3d.ts";
import { parseProject, projectLevel, type Project } from "../../src/project3d.ts";

export type Workspace = { project: Project; active: string };
export type Action = "new" | "copyLevel" | "earlier" | "later" | "startLevel" | "deleteLevel";

export function openWorkspace(project: Project): Workspace {
  return { project, active: project.start };
}

/** A model edit affects every scene. Validate all of them before recording history. */
export function editLevel({ project, active }: Workspace, level: Level): Workspace {
  const { assets, version, ...scene } = level;
  if (version !== 1 || !project.levels.some(p => p.id === active)) throw new Error("Unknown project level");
  const levels = project.levels.map(p =>
    p.id === active ? { ...scene, id: active, instances: p.instances, exits: p.exits } : p,
  );
  return { project: parseProject({ ...project, levels, assets }), active };
}

export function editProject(workspace: Workspace, action: Action): Workspace {
  const { project } = workspace;
  const levels = [...project.levels];
  let { active } = workspace;
  let { start } = project;
  const index = levels.findIndex(p => p.id === active);
  const item = levels[index];
  if (!item) throw new Error("Choose a level first.");
  if (action === "new" || action === "copyLevel") {
    let i = 1;
    while (levels.some(p => p.id === "level-" + i || p.name === "Island " + i)) i++;
    // Never reuse a deleted scene's identity on a parallel branch.
    active = Array.from(crypto.getRandomValues(new Uint8Array(16)), n =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    const next =
      action === "copyLevel"
        ? { ...item, name: item.name.slice(0, 59).replace(/[\uD800-\uDBFF]$/, "") + " copy", id: active }
        : {
            id: active,
            name: "Island " + i,
            heights: Array.from({ length: 17 }, () => Array(21).fill(0)),
            spawns: [
              { x: 9, z: 12 },
              { x: 11, z: 12 },
            ],
            gems: [{ x: 10, z: 4 }],
            objects: [],
          };
    levels.splice(index + 1, 0, next);
  } else if (action === "startLevel") start = active;
  else if (action === "deleteLevel") {
    levels.splice(index, 1);
    const next = levels[index] ?? levels[index - 1];
    if (!next) throw new Error("Keep at least one level.");
    active = next.id;
    if (start === item.id) start = active;
  } else {
    const dest = index + (action === "earlier" ? -1 : 1);
    if (!levels[dest]) throw new Error("Cannot move past the end of the list.");
    levels.splice(index, 1);
    levels.splice(dest, 0, item);
  }
  return { project: parseProject({ ...project, levels, start }), active };
}

/** Standalone files receive a fresh level ID on open. Include its overhead in the size check. */
export function exportStandalone({ project, active }: Workspace) {
  const level = projectLevel(project, active);
  try {
    parseProject(level);
  } catch (cause) {
    throw new RangeError(
      "Level exceeds the 4 MiB limit on reopen. Use Save project or remove unused assets.",
      { cause },
    );
  }
  return level;
}
