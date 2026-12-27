import { projectLevel, type Project } from "../../src/project3d.ts";
import { entry } from "../../src/tar.ts";

export function archive(runtime: ArrayBuffer, project: Project) {
  const reachable = new Set([project.start]);
  for (const id of reachable) {
    for (const exit of project.levels.find(l => l.id === id)?.exits ?? []) reachable.add(exit.destination);
  }
  const levels = project.levels
    .filter(l => reachable.has(l.id))
    .map(({ instances: _instances, ...level }) => level);
  const level =
    levels.length === 1
      ? projectLevel(project)
      : { projectVersion: 1, start: project.start, levels, assets: project.assets };
  const used = new Set(levels.flatMap(l => l.objects.map(p => p.asset)));
  level.assets = level.assets.filter(a => used.has(a.id));
  return new Blob(
    [runtime, entry("level.json", new TextEncoder().encode(JSON.stringify(level))), new Uint8Array(1024)],
    { type: "application/x-tar" },
  );
}
