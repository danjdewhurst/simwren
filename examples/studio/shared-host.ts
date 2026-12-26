import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { isDeepStrictEqual as equal } from "node:util";
import { acceptsHost, requireLocalHost } from "../../src/server.ts";
import { parseProject, type Project } from "../../src/project3d.ts";
import type { Placement } from "../../src/level3d.ts";

type Change = { from: Project; to: Project; touches: Set<string>; blocked?: boolean };
const key = (p: Placement) => p.x + "," + p.z;
const index = (items: Placement[]) => new Map(items.map(p => [key(p), p]));

// Remember overlaps even if another author later restores identical values.
function touches(from: Project, to: Project) {
  const result = new Set<string>();
  function fields(a: object, b: object, prefix: string, skip: string) {
    for (const field of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (field !== skip && !equal(Reflect.get(a, field), Reflect.get(b, field))) result.add(prefix + field);
  }
  fields(from, to, "", "levels");
  if (
    !equal(
      from.levels.map(l => l.id),
      to.levels.map(l => l.id),
    )
  )
    result.add("levels");
  else
    from.levels.forEach((scene, i) => {
      const next = to.levels[i];
      if (!next || equal(scene, next)) return;
      const prefix = i + "/";
      fields(scene, next, prefix, "objects");
      const a = index(scene.objects),
        b = index(next.objects);
      for (const id of new Set([...a.keys(), ...b.keys()]))
        if (!equal(a.get(id), b.get(id))) result.add(prefix + id);
      const common = (items: Placement[]) => items.map(key).filter(k => a.has(k) && b.has(k));
      if (!equal(common(scene.objects), common(next.objects)))
        for (const id of common(scene.objects)) result.add(prefix + id);
    });
  return result;
}
type Member = {
  name: string;
  role: "editor" | "viewer";
  seen: number;
  selection?: { level: string; x?: number; z?: number };
  undo: Change[];
  redo: Change[];
  last?: { id: string; revision: string };
};

function overlap(): never {
  throw new Error("Another edit overlaps this history entry.");
}

// Apply only the author's changes. Treat each placement as one unit, even when
// different properties changed. Preserve the order of surviving placements.
function placements(from: Placement[], to: Placement[], current: Placement[]) {
  const before = index(from),
    after = index(to),
    result = index(current);
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const next = after.get(id);
    if (equal(before.get(id), next)) continue;
    if (!equal(before.get(id), result.get(id))) overlap();
    if (next) result.set(id, next);
    else result.delete(id);
  }
  // Restore deleted items in their original slots. A concurrent insertion
  // or reorder makes the relative order ambiguous.
  if (to.some(item => !before.has(key(item)))) {
    const surviving = [...result.keys()].filter(id => before.has(id));
    if (
      !equal(
        surviving,
        to.map(key).filter(id => before.has(id) && result.has(id)),
      ) ||
      [...result.keys()].some(id => !after.has(id))
    )
      overlap();
    return to.flatMap(item => result.get(key(item)) ?? []);
  }
  const common = (items: Placement[]) => items.map(key).filter(id => before.has(id) && after.has(id));
  if (!equal(common(from), common(to))) overlap();
  return [...result.values()];
}

function apply({ from, to }: Change, current: Project) {
  function merge(a: unknown, b: unknown, c: unknown, path: string): unknown {
    if (equal(a, b)) return c;
    if (equal(a, c)) return b;
    if (path === "levels" && Array.isArray(a) && Array.isArray(b) && Array.isArray(c)) {
      const ids = (list: Project["levels"]) => list.map(l => l.id);
      if (!equal(ids(a), ids(b)) || !equal(ids(a), ids(c))) overlap();
      return a.map((level, i) => merge(level, b[i], c[i], "scene"));
    }
    if (path === "objects" && Array.isArray(a) && Array.isArray(b) && Array.isArray(c))
      return placements(a, b, c);
    if (path !== "" && path !== "scene") overlap();
    const left = a as Record<string, unknown>,
      right = b as Record<string, unknown>,
      live = c as Record<string, unknown>;
    const result = { ...live };
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const value = merge(left[key], right[key], live[key], key);
      if (value === undefined) delete result[key];
      else result[key] = value;
    }
    return result;
  }
  return parseProject(merge(from, to, current, ""));
}

export function roster(input: unknown) {
  const members = new Map<string, Member>();
  if (!Array.isArray(input) || !input.length || input.length > 16)
    throw new Error("Use 1–16 Studio members.");
  for (const item of input) {
    const { name, role, token } = item ?? {};
    if (
      typeof name !== "string" ||
      !/^[- A-Za-z0-9_]{1,24}$/.test(name) ||
      !name.trim() ||
      [...members.values()].some(m => m.name === name) ||
      (role !== "editor" && role !== "viewer") ||
      typeof token !== "string" ||
      !/^[a-zA-Z0-9_-]{32,128}$/.test(token) ||
      members.has(token)
    )
      throw new Error(
        "Use unique Studio names, editor or viewer roles and unique tokens of 32–128 URL-safe characters.",
      );
    members.set(token, { name, role, seen: 0, undo: [], redo: [] });
  }
  return members;
}

export function sharedHost(assets: Server, initial: Project, members: ReturnType<typeof roster>) {
  let project = initial,
    revision = randomUUID(),
    owner = "Host";
  // A client that sees another value holds a project that this process never had.
  const session = randomUUID();
  // Attribute the current placement, independent of subsequent edits elsewhere.
  const cellKey = (level: string, x: number, z: number) => JSON.stringify([level, x, z]);
  function objects(value: Project) {
    const result = new Map<string, Placement>();
    for (const scene of value.levels)
      for (const item of scene.objects) result.set(cellKey(scene.id, item.x, item.z), item);
    return result;
  }
  const owners = new Map<string, string>();
  function describe(selection: Member["selection"]) {
    const scene = project.levels.find(l => l.id === selection?.level);
    if (!scene || !selection) return "";
    const { x, z } = selection;
    if (x === undefined || z === undefined) return scene.name;
    const author = owners.get(cellKey(scene.id, x, z));
    return scene.name + " · X " + x + " Z " + z + (author ? " (edited by " + author + ")" : "");
  }
  const server = createServer(async (req, res) => {
    if (req.url !== "/sync") return void assets.emit("request", req, res);
    res.setHeader("Cache-Control", "no-store");
    const member = members.get(req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? "");
    if (
      !member ||
      req.method !== "POST" ||
      !acceptsHost(server, req.headers.host) ||
      (req.headers.origin && req.headers.origin !== "http://" + req.headers.host)
    )
      return void res.writeHead(403).end();
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024 + 2048) return void res.writeHead(413).end();
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks).toString());
      if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
      const { action, id, selection, base } = data;
      const now = Date.now();
      member.seen = now;
      member.selection =
        typeof selection?.level === "string" && selection.level.length <= 128
          ? {
              level: selection.level,
              ...(Number.isSafeInteger(selection.x) && Number.isSafeInteger(selection.z)
                ? { x: selection.x, z: selection.z }
                : {}),
            }
          : undefined;
      let superseded = false,
        accepted = false,
        conflict = false,
        blocked = false;
      if (action !== undefined || "project" in data) {
        if (member.role !== "editor") return void res.writeHead(403).end();
        if (!["edit", "undo", "redo"].includes(action) || typeof id !== "string" || !id || id.length > 64)
          throw Error();
        if (member.last?.id === id) {
          superseded = member.last.revision !== revision;
          accepted = action === "edit" && !superseded;
        } else if (base !== revision) conflict = true;
        else {
          let next: Project | undefined;
          const source = action === "redo" ? member.redo : member.undo;
          const target = action === "undo" ? member.redo : member.undo;
          if (action === "edit") next = parseProject(data.project);
          else {
            const change = source.at(-1);
            if (change && !change.blocked)
              try {
                next = apply(change, project);
              } catch {
                blocked = true;
              }
            else blocked = true;
          }
          if (next) {
            if (action === "edit") member.redo.length = 0;
            else source.pop();
            const changed = touches(project, next);
            for (const other of members.values()) {
              if (other === member) continue;
              for (const entry of [...other.undo, ...other.redo])
                if (
                  changed.has("levels") ||
                  entry.touches.has("levels") ||
                  [...changed].some(key => entry.touches.has(key))
                )
                  entry.blocked = true;
            }
            target.push({ from: next, to: project, touches: changed });
            if (target.length > 30) target.shift();
            const old = objects(project),
              updated = objects(next);
            for (const key of old.keys()) if (!updated.has(key)) owners.delete(key);
            for (const [key, item] of updated) if (!equal(old.get(key), item)) owners.set(key, member.name);
            project = next;
            revision = randomUUID();
            owner = member.name;
            member.last = { id, revision };
            accepted = action === "edit";
          }
        }
      }
      const people = [...members.values()]
        .filter(m => now - m.seen < 8000)
        .map(({ name, role, selection }) => ({ name, role, selection: describe(selection) }));
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          name: member.name,
          role: member.role,
          session,
          revision,
          owner,
          people,
          superseded,
          conflict,
          blocked,
          undo: !!member.undo.length,
          redo: !!member.redo.length,
          // The author of an accepted edit already has the project. It can be large.
          project: conflict || (base !== revision && !accepted) ? project : undefined,
        }),
      );
    } catch {
      res.writeHead(400).end();
    }
  });
  server.once("close", () => assets.close());
  requireLocalHost(server);
  requireLocalHost(assets, server);
  server.on("upgrade", (req, socket, head) => assets.emit("upgrade", req, socket, head));
  return server;
}
