import { type Asset, type Level, projectLibrary } from "./level3d-core.ts";

export type Project = {
  projectVersion: 1;
  start: string;
  assets: Asset[];
  levels: (Omit<Level, "assets" | "version"> & { id: string })[];
};

const limit = 4 * 1024 * 1024;

function checkSize(text: string) {
  if (text.length > limit || new TextEncoder().encode(text).length > limit)
    throw new RangeError("Project exceeds 4 MiB. Remove unused assets or levels.");
}

function record(input: unknown, path: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new TypeError(`Expected an object at ${path}`);
  return input as Record<string, unknown>;
}

/** Validate every level and copy the library once. Migrate a standalone v1 level to level-1. */
export function parseProject(input: unknown): Project {
  const data = record(input, "project");
  const legacy = "version" in data;
  if (legacy) {
    if ("projectVersion" in data || "levels" in data || "start" in data)
      throw new TypeError("Use either a standalone level or a project");
    if (data.version !== 1) throw new TypeError("Expected level version 1");
  } else {
    if (data.projectVersion !== 1) throw new TypeError("Expected project version 1");
    if (["name", "objects", "heights", "spawns", "gems"].some(key => key in data))
      throw new TypeError("Put level fields inside levels");
  }
  const raw = legacy ? [data] : data.levels;
  if (!Array.isArray(raw) || !raw.length || raw.length > 16) throw new RangeError("Expected 1 to 16 levels");
  const library = projectLibrary(data.assets);
  const ids = new Set<string>();
  const levels = Array.from(raw, (value, index) => {
    const path = `levels[${index}]`;
    const level = record(value, path);
    if (!legacy && ["assets", "version", "projectVersion", "levels", "start"].some(key => key in level))
      throw new TypeError(`Unexpected project or standalone level fields at ${path}`);
    const id = legacy ? "level-1" : level.id;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(id))
      throw new TypeError(`Expected 1–32 letters, digits, underscores or hyphens at ${path}.id`);
    if (ids.has(id)) throw new RangeError(`Duplicate level ID at ${path}`);
    ids.add(id);
    try {
      return { id, ...library.parse(level) };
    } catch (cause) {
      const ErrorType = cause instanceof RangeError ? RangeError : TypeError;
      throw new ErrorType(`${path}: ${cause instanceof Error ? cause.message : "Invalid level"}`, { cause });
    }
  });
  const start = legacy ? "level-1" : data.start;
  if (typeof start !== "string" || !ids.has(start)) throw new RangeError("Unknown start level");
  const project: Project = { projectVersion: 1, start, assets: library.assets, levels };
  checkSize(JSON.stringify(project));
  return project;
}

/** Read UTF-8 JSON up to 4 MiB, including whitespace. */
export function readProject(text: string): Project {
  if (typeof text !== "string") throw new TypeError("Expected project JSON text");
  checkSize(text);
  return parseProject(JSON.parse(text));
}

/** Copy one level and the shared library from a validated project. Defaults to the start level. */
export function projectLevel(project: Project, id = project.start): Level {
  const level = project.levels.find(item => item.id === id);
  if (!level) throw new RangeError("Unknown level ID");
  const { name, heights, objects, spawns, gems } = level;
  return structuredClone({ version: 1, name, heights, assets: project.assets, objects, spawns, gems });
}
