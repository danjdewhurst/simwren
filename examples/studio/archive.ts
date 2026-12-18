import { projectLevel, type Project } from "../../src/project3d.ts";

// Regular files only. All paths come from the runtime manifest, never from project text.
export function entry(path: string, bytes: Uint8Array) {
  if (!/^[\w./-]{1,99}$/.test(path) || path.startsWith("/") || path.includes(".."))
    throw new Error("Invalid runtime path");
  const file = new Uint8Array(512 + Math.ceil(bytes.length / 512) * 512);
  const put = (offset: number, text: string) => file.set(new TextEncoder().encode(text), offset);
  put(0, path);
  put(100, "0000644");
  put(108, "0000000");
  put(116, "0000000");
  put(124, bytes.length.toString(8).padStart(11, "0"));
  put(136, "00000000000\0        0");
  put(257, "ustar\x0000");
  const sum = file.subarray(0, 512).reduce((a, b) => a + b, 0);
  put(148, sum.toString(8).padStart(6, "0") + "\0 ");
  file.set(bytes, 512);
  return file;
}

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
