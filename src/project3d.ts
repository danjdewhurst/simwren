import { type Asset, type Placement, type Level, projectLibrary } from "./level3d-core.ts";

const editable = [
  "scale",
  "role",
  "channel",
  "shape",
  "gravity",
  "bounce",
  "elevation",
  "joint",
  "anchorX",
  "anchorZ",
  "limit",
  "breakImpulse",
  "mass",
  "friction",
  "impulseX",
  "impulseZ",
] as const;
type Field = (typeof editable)[number];
type Prefab = { name: string; objects: Placement[] };
type Instance = { name: string; group: string; independent?: true; overrides: Field[][] };

type Exit = { x: number; z: number; condition: "touch" | "complete"; destination: string; spawn: 0 | 1 };
export type Project = {
  prefabs?: Prefab[];
  projectVersion: 1;
  start: string;
  assets: Asset[];
  levels: (Omit<Level, "assets" | "version"> & { id: string; exits?: Exit[]; instances?: Instance[] })[];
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

function entries(value: unknown, path: string) {
  if (!Array.isArray(value) || value.length > 128)
    throw new RangeError("Expected up to 128 entries at " + path);
  return Array.from(value, v => record(v, path));
}

function only(data: Record<string, unknown>, keys: readonly string[]) {
  for (const key of Object.keys(data))
    if (!keys.includes(key))
      throw new TypeError("Unexpected prefab field " + key + ". Nested prefabs are not supported.");
}

function instances(input: unknown, objects: Placement[], prefabs: Prefab[]): Instance[] {
  const used = new Set<string>();
  return entries(input, "instances").map(data => {
    only(data, ["group", "name", "overrides", "independent"]);
    if (data.independent !== undefined && data.independent !== true)
      throw new TypeError("Invalid independent flag");
    const { group, name, overrides } = data;
    const template = prefabs.find(p => p.name === name);
    if (!template || typeof group !== "string" || !group || used.has(group))
      throw new Error("Unknown prefab or duplicate instance group");
    used.add(group);
    const members = objects.filter(p => p.group === group);
    const origin = members[0],
      base = template.objects[0];
    if (
      !origin ||
      !base ||
      members.length !== template.objects.length ||
      !Array.isArray(overrides) ||
      overrides.length !== members.length
    )
      throw new Error("Incomplete prefab instance. Detach before changing group membership.");
    const angle = ((origin.rotation ?? 0) - (base.rotation ?? 0) + 360) % 360;
    const fields = members.map((member, i) => {
      const source = template.objects[i],
        keys = overrides[i];
      if (
        !source ||
        !Array.isArray(keys) ||
        keys.length > editable.length ||
        new Set(keys).size !== keys.length ||
        !Array.from(keys).every(k => editable.includes(k))
      )
        throw new Error("Invalid prefab overrides");
      let x = source.x - base.x,
        z = source.z - base.z;
      for (let turn = 0; turn < angle; turn += 90) [x, z] = [z, -x];
      if (
        member.asset !== source.asset ||
        member.x !== origin.x + x ||
        member.z !== origin.z + z ||
        (member.rotation ?? 0) !== ((source.rotation ?? 0) + angle) % 360 ||
        editable.some(k => !keys.includes(k) && member[k] !== source[k])
      )
        throw new Error("Prefab mismatch in " + group + ". Detach before changing group membership.");
      return Array.from(keys) as Field[];
    });
    return {
      group,
      name: template.name,
      ...(data.independent ? { independent: true as const } : {}),
      overrides: fields,
    };
  });
}

/** Validate every level and copy the library once. Migrate a standalone v1 level to level-1. */
export function parseProject(input: unknown): Project {
  const data = record(input, "project");
  if ("exits" in data) throw new Error("Put exits inside project levels");
  const legacy = "version" in data;
  if (legacy) {
    if ("projectVersion" in data || "levels" in data || "start" in data)
      throw new TypeError("Use either a standalone level or a project");
    if (data.version !== 1) throw new TypeError("Expected level version 1");
  } else {
    if (data.projectVersion !== 1) throw new TypeError("Expected project version 1");
    if (
      [
        "name",
        "objects",
        "heights",
        "spawns",
        "gems",
        "npc",
        "rules",
        "appearance",
        "panels",
        "quest",
        "environment",
        "layoutSeed",
        "instances",
      ].some(key => key in data)
    )
      throw new TypeError("Put level fields inside levels");
  }
  const raw = legacy ? [data] : data.levels;
  if (!Array.isArray(raw) || !raw.length || raw.length > 16) throw new RangeError("Expected 1 to 16 levels");
  const library = projectLibrary(data.assets);
  if (legacy && ("prefabs" in data || "instances" in data)) throw new Error("Use a project for prefabs");
  const names = new Set<string>();
  const prefabs =
    data.prefabs === undefined
      ? []
      : entries(data.prefabs, "prefabs").map(item => {
          only(item, ["name", "objects"]);
          const { name } = item;
          if (
            typeof name !== "string" ||
            !name.trim() ||
            name.trim() !== name ||
            name.length > 48 ||
            names.has(name)
          )
            throw new Error("Choose a unique prefab name of 1–48 characters");
          names.add(name);
          for (const obj of entries(item.objects, "prefab objects"))
            only(obj, ["x", "z", "rotation", "asset", ...editable]);
          const objects = library.template(item.objects);
          if (!objects.length) throw new Error("Empty prefab");
          return { name, objects };
        });
  const ids = new Set<string>();
  const levels = Array.from(raw, (value, index) => {
    const path = `levels[${index}]`;
    const level = record(value, path);
    if (
      !legacy &&
      ["assets", "version", "projectVersion", "levels", "start", "prefabs"].some(key => key in level)
    )
      throw new TypeError(`Unexpected project or standalone level fields at ${path}`);
    const id = legacy ? "level-1" : level.id;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(id))
      throw new TypeError(`Expected 1–32 letters, digits, underscores or hyphens at ${path}.id`);
    if (ids.has(id)) throw new RangeError(`Duplicate level ID at ${path}`);
    ids.add(id);
    try {
      const cells = new Set<number>();
      const exits =
        level.exits === undefined
          ? []
          : entries(level.exits, path + ".exits").map((item, i): Exit => {
              const { x, z } = library.cell(item, `exits[${i}]`);
              const { condition, destination, spawn } = item;
              if (
                Object.keys(item).length !== 5 ||
                (condition !== "touch" && condition !== "complete") ||
                typeof destination !== "string" ||
                (spawn !== 0 && spawn !== 1)
              )
                throw new TypeError("Choose an exit condition, destination and spawn");
              const key = z * 21 + x;
              if (cells.has(key)) throw new Error("Duplicate exit cell");
              cells.add(key);
              return { x, z, condition, destination, spawn: spawn === 0 ? 0 : 1 };
            });
      const scene = library.parse(level, exits);
      if (scene.spawns.some(p => cells.has(p.z * 21 + p.x))) throw new Error("Move the exit off the spawn");
      const links = level.instances === undefined ? [] : instances(level.instances, scene.objects, prefabs);
      return {
        id,
        ...scene,
        ...(exits.length ? { exits } : {}),
        ...(links.length ? { instances: links } : {}),
      };
    } catch (cause) {
      const ErrorType = cause instanceof RangeError ? RangeError : TypeError;
      throw new ErrorType(`${path}: ${cause instanceof Error ? cause.message : "Invalid level"}`, { cause });
    }
  });
  for (const level of levels)
    for (const exit of level.exits ?? []) {
      if (!ids.has(exit.destination) || exit.destination === level.id)
        throw new RangeError(
          `Exit at ${level.id} (${exit.x}, ${exit.z}) needs another level. Change or remove the exit first.`,
        );
    }
  const start = legacy ? "level-1" : data.start;
  if (typeof start !== "string" || !ids.has(start)) throw new RangeError("Unknown start level");
  const project: Project = {
    projectVersion: 1,
    start,
    assets: library.assets,
    levels,
    ...(prefabs.length ? { prefabs } : {}),
  };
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
  const { id: _id, exits: _exits, instances: _instances, ...scene } = level;
  return structuredClone({ version: 1, assets: project.assets, ...scene });
}
