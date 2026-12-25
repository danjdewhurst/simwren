import { parseQuest, type Quest, parsePanels, type Panel, parseRules, type Rules } from "./rules3d.ts";
import { parseCalendar, type Calendar } from "./environment.ts";
import { measureGLTF } from "./gltf.ts";
import { defineWorld, overlaps, type World } from "./world3d.ts";

export type Cell = { x: number; z: number };
const roles = ["dynamic", "switch", "trigger", "door", "lift", "objective"] as const;
export type Placement = Cell & {
  objectId?: string;
  asset: string;
  rotation?: number;
  scale?: number;
  group?: string;
  role?: (typeof roles)[number];
  channel?: number;
  shape?: "box" | "ball";
  gravity?: number;
  bounce?: number;
  mass?: number;
  friction?: number;
  impulseX?: number;
  impulseZ?: number;
  joint?: "hinge" | "suspension";
  anchorX?: number;
  anchorZ?: number;
  limit?: number;
  breakImpulse?: number;
  elevation?: number;
};
/** Full collider dimensions in metres. Triangle positions are relative to the base centre. */
export type Asset = {
  id: string;
  color: string;
  width: number;
  depth: number;
  height: number;
  vertices: number[];
  gltf?: string;
};
export type Appearance = {
  sun: "west" | "east" | "north" | "south";
  shadows: "off" | "low" | "standard";
  fog: "clear" | "mist" | "dusk";
  particles: "none" | "snow" | "fireflies";
  reduced: boolean;
};

function parseAppearance(value: unknown): Appearance {
  const data = record(value, "appearance");
  function choice<const T extends string>(key: string, options: T[]): T {
    const item = options.find(option => option === data[key]);
    if (!item) throw new TypeError(`Expected ${options.join(", ")} at appearance.${key}`);
    return item;
  }
  if (typeof data.reduced !== "boolean") throw new TypeError("Expected a boolean at appearance.reduced");
  return {
    sun: choice("sun", ["west", "east", "north", "south"]),
    shadows: choice("shadows", ["off", "low", "standard"]),
    fog: choice("fog", ["clear", "mist", "dusk"]),
    particles: choice("particles", ["none", "snow", "fireflies"]),
    reduced: data.reduced,
  };
}

export type BehaviourTree = {
  sight: number;
  hearing: number;
  memory: number;
  budget: number;
  factions: ("red" | "blue")[];
  red: number;
  blue: number;
  branches: {
    sense: "sight" | "hearing" | "memory";
    attitude: "any" | "hostile" | "neutral" | "friendly";
    action: "follow" | "wait" | "patrol";
    change: number;
  }[];
};

function parseTree(value: unknown): BehaviourTree {
  const data = record(value, "npc.tree");
  function integer(item: unknown, key: string, min: number, max: number) {
    const n = bounded(item, "npc.tree." + key, min, max);
    if (!Number.isInteger(n)) throw new RangeError("Expected an integer at npc.tree." + key);
    return n;
  }
  function choice<const T extends string>(item: unknown, key: string, options: T[]): T {
    const match = options.find(o => o === item);
    if (!match) throw new TypeError("Expected " + options.join(", ") + " at npc.tree." + key);
    return match;
  }
  return {
    sight: integer(data.sight, "sight", 0, 25),
    hearing: integer(data.hearing, "hearing", 0, 25),
    memory: integer(data.memory, "memory", 0, 200),
    budget: integer(data.budget, "budget", 1, 8),
    red: integer(data.red, "red", -10, 10),
    blue: integer(data.blue, "blue", -10, 10),
    factions: Array.from(list(data.factions, "npc.tree.factions", 2, 2), f =>
      choice(f, "factions", ["red", "blue"]),
    ),
    branches: Array.from(list(data.branches, "npc.tree.branches", 1, 8), (v, i) => {
      const path = "branches[" + i + "]";
      const b = record(v, "npc.tree." + path);
      return {
        sense: choice(b.sense, path + ".sense", ["sight", "hearing", "memory"]),
        attitude: choice(b.attitude, path + ".attitude", ["any", "hostile", "neutral", "friendly"]),
        action: choice(b.action, path + ".action", ["follow", "wait", "patrol"]),
        change: integer(b.change, path + ".change", -10, 10),
      };
    }),
  };
}

export type Level = {
  version: 1;
  name: string;
  heights: number[][];
  assets: Asset[];
  objects: Placement[];
  spawns: Cell[];
  gems: Cell[];
  npc?: Cell & { behaviour: "idle" | "patrol" | "chase" | "tree"; tree?: BehaviourTree; waypoints: Cell[] };
  rules?: Rules;
  quest?: Quest;
  panels?: Panel[];
  layoutSeed?: number;
  environment?: Calendar;
  appearance?: Appearance;
};

const builtins = new Set(["pine", "oak", "rock", "crate"]);
type Triangle = [number, number, number, number, number, number, number, number, number];
const triangles = 2048;
const maxSlope = 0.75;
/** Rounded sizes can pass an exact contact by a few ulps. Match the slack of the world colliders. */
const epsilon = 1e-9;

/** True if the triangle that starts at a vertex offset has no area. */
function empty(vertices: number[], offset: number) {
  const [ax, ay, az, bx, by, bz, cx, cy, cz] = vertices.slice(offset, offset + 9) as Triangle;
  const x = bx - ax,
    y = by - ay,
    z = bz - az;
  return (
    Math.hypot(
      y * (cz - az) - z * (cy - ay),
      z * (cx - ax) - x * (cz - az),
      x * (cy - ay) - y * (cx - ax),
    ) === 0
  );
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Expected an object at ${path}`);
  return value as Record<string, unknown>;
}

function list(value: unknown, path: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max)
    throw new RangeError(`Expected ${min} to ${max} entries at ${path}`);
  return value;
}

function bounded(value: unknown, path: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    throw new RangeError(`Expected a number from ${min} to ${max} at ${path}`);
  return value || 0;
}

function cell(value: unknown, path: string): Cell {
  const p = record(value, path);
  const x = bounded(p.x, `${path}.x`, 1, 19);
  const z = bounded(p.z, `${path}.z`, 1, 15);
  if (!Number.isInteger(x) || !Number.isInteger(z))
    throw new RangeError(`Expected integer coordinates at ${path}`);
  return { x, z };
}

function asset(value: unknown, path: string): Asset {
  const data = record(value, path);
  const { id, color } = data;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(id))
    throw new TypeError(`Expected 1–32 letters, digits, underscores or hyphens at ${path}.id`);
  if (typeof color !== "string" || !/^#[a-fA-F0-9]{6}$/.test(color))
    throw new TypeError(`Expected #rrggbb at ${path}.color`);
  const raw = list(data.vertices, `${path}.vertices`, 0, 9 * triangles);
  const gltf = data.gltf;
  if (gltf !== undefined && (typeof gltf !== "string" || !gltf || builtins.has(id)))
    throw new TypeError(`Invalid glTF at ${path}`);
  if ((builtins.has(id) || gltf !== undefined) !== (raw.length === 0) || raw.length % 9)
    throw new RangeError(`Use complete triangles for custom models and no vertices for built-ins at ${path}`);
  const vertices = Array.from(raw, (n, i) =>
    i % 3 === 1
      ? bounded(n, `${path}.vertices[${i}]`, 0, 1)
      : bounded(n, `${path}.vertices[${i}]`, -0.5, 0.5),
  );
  for (let i = 0; i < vertices.length; i += 9) {
    if (empty(vertices, i)) throw new RangeError(`Empty triangle at ${path}.vertices[${i}]`);
  }
  return {
    id,
    color,
    width: bounded(data.width, `${path}.width`, 0.1, 8),
    depth: bounded(data.depth, `${path}.depth`, 0.1, 8),
    height: bounded(data.height, `${path}.height`, 0.5, 8),
    vertices,
    ...(gltf === undefined ? {} : { gltf }),
  };
}

function options(data: Record<string, unknown>, path: string) {
  const result: Omit<Placement, "x" | "z" | "asset"> = {};
  for (const [key, min, max] of [
    ["rotation", 0, 270],
    ["scale", 0.25, 4],
    ["channel", 1, 8],
    ["gravity", 1, 30],
    ["bounce", 0, 1],
    ["mass", 0.25, 100],
    ["friction", 0, 1],
    ["impulseX", -20, 20],
    ["impulseZ", -20, 20],
    ["anchorX", -18, 18],
    ["anchorZ", -18, 18],
    ["limit", 0.05, 180],
    ["breakImpulse", 0.1, 1000],
    ["elevation", 0, 5],
  ] as const) {
    if (data[key] !== undefined) result[key] = bounded(data[key], path + "." + key, min, max);
  }
  if ((result.rotation ?? 0) % 90 || !Number.isInteger(result.channel ?? 1))
    throw new RangeError(`Use quarter turns and integer channels at ${path}`);
  if (data.group !== undefined) {
    if (typeof data.group !== "string" || !/^[a-zA-Z0-9_-]{1,24}$/.test(data.group))
      throw new TypeError("Group names need 1–24 letters, digits, underscores or hyphens.");
    result.group = data.group;
  }
  if (data.role !== undefined) {
    const role = roles.find(r => r === data.role);
    if (!role) throw new TypeError(`Unknown role at ${path}`);
    result.role = role;
  }
  if (data.shape !== undefined) {
    if (data.shape !== "box" && data.shape !== "ball") throw new TypeError(`Unknown shape at ${path}`);
    result.shape = data.shape;
  }
  if (data.joint !== undefined) {
    if (data.joint !== "hinge" && data.joint !== "suspension")
      throw new TypeError("Unknown joint at " + path);
    result.joint = data.joint;
    if (
      !Number.isInteger(result.anchorX) ||
      !Number.isInteger(result.anchorZ) ||
      result.limit === undefined ||
      result.shape === "ball"
    )
      throw new RangeError("Choose a box, static anchor and joint limit at " + path);
    if (result.joint === "suspension" && (result.limit > 5 || result.impulseX || result.impulseZ))
      throw new RangeError("Use at most 5 m of suspension travel and zero horizontal impulse at " + path);
  } else if (result.anchorX !== undefined || result.anchorZ !== undefined || result.limit !== undefined)
    throw new RangeError("Select a joint for the anchor and limit at " + path);
  if ((result.joint || result.breakImpulse !== undefined) && result.role !== "dynamic")
    throw new RangeError("Only dynamic bodies support joints or breaks at " + path);
  return result;
}

// Local offsets survive quarter turns, group copies and prefab instantiation.
export function anchorCell(p: Placement) {
  let x = p.anchorX ?? 0,
    z = p.anchorZ ?? 0;
  for (let r = p.rotation ?? 0; r > 0; r -= 90) [x, z] = [z, -x];
  return { x: p.x + x, z: p.z + z };
}

function library(input: unknown) {
  const models = new Map<string, Asset>();
  const counts = new Map<string, ReturnType<typeof measureGLTF>>();
  let uniqueTriangles = 0,
    gltfTriangles = 0,
    encoded = 0;
  const assets = Array.from(list(input, "assets", 0, 16), (v, i) => {
    const model = asset(v, `assets[${i}]`);
    if (models.has(model.id)) throw new RangeError(`Duplicate asset ID at assets[${i}]`);
    if (model.gltf) {
      encoded += model.gltf.length;
      if (encoded > 4194304) throw new RangeError("Use up to 4 MiB of encoded models");
      const count = measureGLTF(model.gltf);
      gltfTriangles += count.triangles;
      if (gltfTriangles > 32768) throw new RangeError("Use up to 32768 glTF triangles");
      counts.set(model.id, count);
    }
    uniqueTriangles += model.vertices.length / 9;
    if (uniqueTriangles > 8192) throw new RangeError("Use at most 8192 imported triangles across all assets");
    models.set(model.id, model);
    return model;
  });
  return { models, counts, assets, encoded };
}

function geometry(input: unknown, { models, counts }: ReturnType<typeof library>, heights?: number[][]) {
  const placements: World["placements"][number][] = [];
  let placedTriangles = 0,
    placedVertices = 0;
  const identifiers = new Set<string>();
  const objects = Array.from(list(input, "objects", 0, 128), (v, i) => {
    const path = `objects[${i}]`;
    const { x, z } = cell(v, path);
    const id = record(v, path).asset;
    const model = typeof id === "string" && models.get(id);
    if (!model) throw new RangeError(`Unknown asset at ${path}`);
    const budget = counts.get(model.id);
    placedVertices += budget?.vertices ?? 0;
    if (placedVertices > 250000)
      throw new RangeError("Use at most 250000 glTF vertices across placed copies");
    placedTriangles += budget?.triangles ?? model.vertices.length / 9;
    if (placedTriangles > 32768)
      throw new RangeError("Use at most 32768 imported triangles across all objects");
    const settings = options(record(v, path), path);
    const objectId = record(v, path).objectId;
    if (objectId !== undefined) {
      if (
        typeof objectId !== "string" ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(objectId) ||
        identifiers.has(objectId)
      )
        throw new TypeError("Invalid or duplicate objectId at " + path);
      identifiers.add(objectId);
      settings.objectId = objectId;
    }
    const scale = settings.scale ?? 1;
    const rotated = (settings.rotation ?? 0) % 180 !== 0;
    const sphere = settings.role === "dynamic" && settings.shape === "ball";
    const diameter = Math.min(model.width, model.depth) * scale;
    const width = sphere ? diameter : (rotated ? model.depth : model.width) * scale;
    const depth = sphere ? diameter : (rotated ? model.width : model.depth) * scale;
    const height = sphere ? diameter : model.height * scale;
    if (heights && (Math.min(x, 20 - x) < width / 2 - epsilon || Math.min(z, 16 - z) < depth / 2 - epsilon))
      throw new RangeError(`Collider outside terrain at ${path}`);
    if (
      placements.some(
        p =>
          Math.abs(p.x - x) < (p.width + width) / 2 - epsilon &&
          Math.abs(p.z - z) < (p.depth + depth) / 2 - epsilon,
      )
    )
      throw new RangeError(`Overlapping colliders at ${path}`);
    placements.push({ x, z, width, depth, kind: model.id, top: (heights?.[z]?.[x] ?? 0) + height });
    return { x, z, asset: model.id, ...settings };
  });
  for (const [i, p] of objects.entries()) {
    if (!p.joint) continue;
    const anchor = anchorCell(p);
    const support = placements[objects.findIndex(o => !o.role && o.x === anchor.x && o.z === anchor.z)];
    if (!support)
      throw new RangeError(
        `Missing static anchor at X ${anchor.x} Z ${anchor.z} for objects[${i}]. Disconnect the joint or move both objects together.`,
      );
    if (heights && p.joint === "suspension" && support.top <= (heights[p.z]?.[p.x] ?? 0) + (p.elevation ?? 0))
      throw new RangeError("Choose a static anchor higher than the platform at objects[" + i + "]");
  }
  return { objects, placements };
}

function scene(data: Record<string, unknown>, shared: ReturnType<typeof library>, exits: Cell[] = []) {
  const name = data.name;
  if (typeof name !== "string" || !name.trim() || name.length > 64)
    throw new TypeError("Expected a level name of 1–64 characters");
  const heights = Array.from(list(data.heights, "heights", 17, 17), (row, z) =>
    Array.from(list(row, `heights[${z}]`, 21, 21), (n, x) => {
      const path = `heights[${z}][${x}]`;
      const y = bounded(n, path, 0, 3);
      if (!Number.isInteger(4 * y)) throw new RangeError(`Use 0.25 m steps at ${path}`);
      return y;
    }),
  );
  const { objects, placements } = geometry(data.objects, shared, heights);
  const used = new Set<number>();
  function markers(key: "spawns" | "gems", min: number, max: number) {
    return Array.from(list(data[key], key, min, max), (v, i) => {
      const path = `${key}[${i}]`;
      const { x, z } = cell(v, path);
      const index = z * 21 + x;
      if (used.has(index)) throw new RangeError(`Duplicate marker at ${path}`);
      used.add(index);
      return { x, z };
    });
  }
  const spawns = markers("spawns", 2, 2);
  const layoutSeed = "layoutSeed" in data ? bounded(data.layoutSeed, "layoutSeed", 0, 0xffffffff) : undefined;
  if (layoutSeed !== undefined && !Number.isInteger(layoutSeed))
    throw new RangeError("Expected an integer at layoutSeed");
  const look = "appearance" in data ? { appearance: parseAppearance(data.appearance) } : {};
  const gemCount = Array.isArray(data.gems) ? data.gems.length : 0;
  const custom = "rules" in data ? { rules: parseRules(data.rules, objects, gemCount, "npc" in data) } : {};
  const quest = "quest" in data ? { quest: parseQuest(data.quest, custom.rules) } : {};
  const ui = "panels" in data ? { panels: parsePanels(data.panels, custom.rules) } : {};
  const gems = markers("gems", "rules" in data ? 0 : 1, 32);
  const world = defineWorld({ id: name, heights, origin: { x: 0, z: 0 }, maxSlope, placements, spawns });
  let npc: Level["npc"];
  if ("npc" in data) {
    const raw = record(data.npc, "npc");
    const { behaviour } = raw;
    if (behaviour !== "idle" && behaviour !== "patrol" && behaviour !== "chase" && behaviour !== "tree")
      throw new TypeError("Choose idle, patrol, chase or tree at npc.behaviour");
    const waypoints = Array.from(list(raw.waypoints, "npc.waypoints", 0, 16), (p, i) =>
      cell(p, "npc.waypoints[" + i + "]"),
    );
    npc = {
      ...cell(raw, "npc"),
      behaviour,
      waypoints,
      ...(behaviour === "tree" || "tree" in raw ? { tree: parseTree(raw.tree) } : {}),
    };
  }
  for (const [i, { x, z }] of [...gems, ...exits, ...(npc ? [npc] : [])].entries()) {
    // At a grid vertex, world3d uses the triangle towards positive X and Z.
    const y = heights[z]?.[x] ?? 0;
    if (
      Math.hypot((heights[z]?.[x + 1] ?? 0) - y, (heights[z + 1]?.[x] ?? 0) - y) > maxSlope ||
      placements.some(p => overlaps(x, z, p))
    )
      throw new RangeError(
        i < gems.length
          ? `Expected walkable terrain at gems[${i}]`
          : i < gems.length + exits.length
            ? "Choose walkable terrain for the exit"
            : "Choose walkable terrain for the NPC",
      );
  }
  return {
    fields: {
      name,
      heights,
      objects,
      spawns,
      gems,
      ...(npc ? { npc } : {}),
      ...custom,
      ...look,
      ...quest,
      ...ui,
      ...(layoutSeed === undefined ? {} : { layoutSeed }),
      ...("environment" in data ? { environment: parseCalendar(data.environment) } : {}),
    },
    world,
  };
}

/** @internal Validate shared geometry once per project. The project enforces the combined byte limit. */
export function projectLibrary(input: unknown) {
  const shared = library(input);
  return {
    assets: shared.assets,
    template(input: unknown) {
      const { objects, placements } = geometry(input, shared);
      // The original anchor is arbitrary. All members must fit with one integer translation.
      for (const [axis, size, extent] of [
        ["x", "width", 20],
        ["z", "depth", 16],
      ] as const) {
        const min = Math.max(...placements.map(p => Math.ceil(p[size] / 2 - epsilon - p[axis])));
        const max = Math.min(...placements.map(p => Math.floor(extent - p[size] / 2 + epsilon - p[axis])));
        if (min > max) throw new RangeError("Prefab cannot fit on terrain");
      }
      return objects;
    },
    cell,
    parse(data: Record<string, unknown>, exits: Cell[]) {
      return scene(data, shared, exits).fields;
    },
  };
}

function validate(input: unknown) {
  const data = record(input, "level");
  if (data.version !== 1) throw new TypeError("Expected level version 1");
  const shared = library(data.assets);
  const { fields, world } = scene(data, shared);
  const level: Level = { version: 1, assets: shared.assets, ...fields };
  if (shared.encoded && new TextEncoder().encode(JSON.stringify(level)).length > 4194304)
    throw new RangeError("Level exceeds 4 MiB. Remove an unused asset.");
  return { level, world };
}

/** Read version 1 JSON into an independent editable copy. Invalid data throws TypeError or RangeError. */
export function parseLevel(input: unknown): Level {
  return validate(input).level;
}

/** Revalidate edits and freeze a detached simulation world. Keep gems and visuals in the level. */
export function compileLevel(level: Level): World {
  return validate(level).world;
}

/** Read local OBJ positions and convex faces. Ignore materials, normals and UVs. */
export function importOBJ(text: string, id: string, color: string): Asset {
  if (typeof text !== "string" || text.length > 524288)
    throw new RangeError("Expected OBJ text up to 524288 characters");
  const points: number[][] = [];
  const coords: number[] = [];
  const faces: { path: string; end: number }[] = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const [op, ...args] = line.replace(/#.*/, "").trim().split(/\s+/);
    const path = `OBJ line ${i + 1}`;
    if (op === "v") {
      if (args.length !== 3 || args.some(n => !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(n)))
        throw new TypeError(`Expected three coordinates at ${path}`);
      points.push(args.map(n => bounded(Number(n), path, -1e9, 1e9)));
    } else if (op === "f") {
      if (args.length < 3 || coords.length / 9 + args.length - 2 > triangles)
        throw new RangeError(`Expected a face within the ${triangles} triangle limit at ${path}`);
      const face = args.map(token => {
        if (!/^-?\d+(?:\/-?\d+|\/(?:-?\d+)?\/-?\d+)?$/.test(token))
          throw new TypeError(`Invalid face index at ${path}`);
        const index = Number(token.split("/")[0]);
        const point = points[index < 0 ? points.length + index : index - 1];
        if (!point) throw new RangeError(`Unknown vertex at ${path}`);
        return point;
      });
      const [first, ...rest] = face;
      let previous: number[] | undefined;
      for (const point of rest) {
        if (first && previous) coords.push(...first, ...previous, ...point);
        previous = point;
      }
      faces.push({ path, end: coords.length });
    }
  }
  if (!coords.length) throw new RangeError("Expected an OBJ face");
  function bounds(axis: number) {
    const values = coords.filter((_, i) => i % 3 === axis);
    const min = Math.min(...values);
    return { min, size: Math.max(...values) - min };
  }
  const axes = [bounds(0), bounds(1), bounds(2)] as const;
  const scale = Math.max(axes[0].size, axes[2].size);
  if (!scale) throw new RangeError("Expected a nonzero OBJ footprint");
  const [width, height, depth] = axes.map(({ size }, axis) =>
    Math.max(axis === 1 ? 0.5 : 0.1, Math.min(8, size / scale)),
  );
  const scaled = coords.map((v, i) => {
    const { min, size } = axes[(i % 3) as 0 | 1 | 2];
    return size ? (v - min) / size - (i % 3 === 1 ? 0 : 0.5) : 0;
  });
  // A vertex on a straight edge gives the fan an empty triangle. The others still cover the face.
  const vertices: number[] = [];
  let offset = 0;
  for (const { path, end } of faces) {
    const kept = vertices.length;
    for (; offset < end; offset += 9)
      if (!empty(scaled, offset)) vertices.push(...scaled.slice(offset, offset + 9));
    if (vertices.length === kept) throw new RangeError(`Expected a face with area at ${path}`);
  }
  return asset({ id, color, width, height, depth, vertices }, "OBJ");
}
