import { existsSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { parseProject, readProject, type Project } from "../../src/project3d.ts";
import { readExport } from "./read.ts";
import { report } from "./revision-report.ts";

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

// Normalize once before branching. Never infer identity from proximity during a merge.
export function identify(input: unknown) {
  const project = parseProject(input);
  for (const level of project.levels) {
    const ids = new Set(level.objects.map(o => o.objectId));
    for (const object of level.objects) {
      if (object.objectId) continue;
      let n = 0;
      do {
        object.objectId = "obj_" + digest([object, n++]);
      } while (ids.has(object.objectId));
      ids.add(object.objectId);
    }
  }
  return parseProject(project);
}

export function serialize(input: unknown) {
  const project = identify(input);
  const text = JSON.stringify(project, null, 2) + "\n";
  if (Buffer.byteLength(text) <= 4 * 1024 * 1024) return text;
  return JSON.stringify(project);
}

type Side = "ours" | "theirs";
export function merge(base: Project, ours: Project, theirs: Project, side?: Side) {
  const conflicts: string[] = [];
  function choose<T>(path: string, a: T, b: T): T {
    conflicts.push(path);
    return side === "theirs" ? b : a;
  }
  function field<T>(path: string, o: T, a: T, b: T): T {
    if (equal(o, a)) return b;
    if (equal(o, b) || equal(a, b)) return a;
    return choose(path, a, b);
  }
  function collection<T>(
    path: string,
    o: T[],
    a: T[],
    b: T[],
    key: (v: T) => string | undefined,
    combine?: (path: string, o: T, a: T, b: T) => T,
  ) {
    if (equal(o, a) || equal(o, b) || equal(a, b)) return field(path, o, a, b);
    if ([...o, ...a, ...b].some(v => !key(v))) return choose(path, a, b);
    const index = (values: T[]) => new Map(values.map(v => [key(v) as string, v]));
    const original = index(o),
      left = index(a),
      right = index(b);
    // Preserve order for physics and prefab membership. Only combine independent appends.
    for (const branch of [left, right]) {
      const expected = [...original.keys()].filter(id => branch.has(id));
      if (!equal([...branch.keys()].slice(0, expected.length), expected))
        return choose(path + " (order)", a, b);
    }
    // Interleave both append lists at their common IDs. Opposite relative orders form a cycle.
    const added = (branch: Map<string, T>) => [...branch.keys()].filter(id => !original.has(id));
    const order = [...original.keys()];
    const other = added(right);
    for (const id of added(left)) {
      if (right.has(id)) {
        while (other.length && !left.has(other[0] ?? "")) order.push(...other.splice(0, 1));
        if (other.shift() !== id) return choose(path + " (order)", a, b);
      }
      order.push(id);
    }
    order.push(...other);
    const items: T[] = [];
    for (const id of order) {
      const prior = original.get(id),
        x = left.get(id),
        y = right.get(id);
      const name = path + "/" + id;
      const value = combine && prior && x && y ? combine(name, prior, x, y) : field(name, prior, x, y);
      if (value !== undefined) items.push(value);
    }
    return items;
  }
  const levels = collection(
    "levels",
    base.levels,
    ours.levels,
    theirs.levels,
    l => l.id,
    (path, o, a, b) => {
      // Two editors can independently allocate the same group label.

      for (const group of new Set(a.objects.map(p => p.group))) {
        if (!group) continue;
        const members = (scene: typeof o) =>
          scene.objects.filter(p => p.group === group).map(p => p.objectId);
        const old = members(o),
          left = members(a),
          right = members(b);
        if (old.some(id => left.includes(id) && right.includes(id))) continue;
        if (right.length && !equal(left, right) && !equal(old, left) && !equal(old, right))
          return choose(path + "/group/" + group, a, b);
      }
      const result = { ...o };
      const keys = new Set([...Object.keys(o), ...Object.keys(a), ...Object.keys(b)] as (keyof typeof o)[]);
      for (const key of keys) {
        const name = path + "/" + key;
        const value =
          key === "objects"
            ? collection(name, o.objects, a.objects, b.objects, p => p.objectId)
            : field(name, o[key], a[key], b[key]);
        if (value === undefined) delete result[key];
        else Object.assign(result, { [key]: value });
      }
      return result;
    },
  );
  const project = {
    projectVersion: 1,
    levels,
    start: field("start", base.start, ours.start, theirs.start),
    assets: collection("assets", base.assets, ours.assets, theirs.assets, a => a.id),
    prefabs: field("prefabs", base.prefabs, ours.prefabs, theirs.prefabs),
  };
  if (conflicts.length && !side)
    throw new Error(
      "Conflicts at " + conflicts.join(", ") + ". Resolve manually or choose --ours or --theirs.",
    );
  try {
    return identify(project);
  } catch (cause) {
    throw new Error("Invalid merge. Check asset references, exits and collisions. " + String(cause));
  }
}

function revision(path: string, ref: string) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./~^-]*$/.test(ref)) throw new Error("Use a branch, tag or commit.");
  const sha = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"], {
    encoding: "utf8",
  }).trim();
  const bytes = execFileSync("git", ["cat-file", "blob", sha + ":" + path], { maxBuffer: 4 * 1024 * 1024 });
  return readProject(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
export function history([command, path, ...args]: string[]) {
  if (path && command === "format" && !args.length) return serialize(readExport(path));
  if (path && command === "diff" && args.length === 2) {
    const [a, b] = args as [string, string];
    return report(revision(path, a), revision(path, b), a, b);
  }
  if (
    path &&
    command === "merge" &&
    (args.length === 3 || (args.length === 4 && ["--ours", "--theirs"].includes(args[3] ?? "")))
  ) {
    const [o, a, b] = args as [string, string, string];
    return serialize(
      merge(revision(path, o), revision(path, a), revision(path, b), args[3]?.slice(2) as Side | undefined),
    );
  }
  throw new Error("Use format FILE, diff FILE LEFT RIGHT or merge FILE BASE LEFT RIGHT [--ours|--theirs]");
}
const main = process.argv[1];
if (import.meta.main ?? (main && existsSync(main) && import.meta.filename === realpathSync(main))) {
  try {
    process.stdout.write(history(process.argv.slice(2)));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Cannot compare projects";
    console.error(
      message.replace(/[\p{Cc}\p{Cf}]/gu, ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")),
    );
    process.exitCode = 1;
  }
}
