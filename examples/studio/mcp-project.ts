import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { type Project, projectLevel, readProject } from "../../src/project3d.ts";
import { finished, type Move, projectGame } from "./game.ts";
import { localRequest } from "./mcp-request.ts";
import { transform } from "./transform.ts";

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

// The process stays in the selected directory. Never follow a replacement link.
function load(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024)
      throw new Error("Expected one regular, unlinked project file up to 4 MiB.");
    const bytes = Buffer.alloc(stat.size + 1);
    let n = 0;
    while (n < bytes.length) {
      const count = readSync(fd, bytes, n, bytes.length - n, null);
      if (!count) break;
      n += count;
    }
    if (n !== stat.size) throw new Error("Project changed during read.");
    const text = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, n));
    return { text, revision: digest(text), project: readProject(text) };
  } finally {
    closeSync(fd);
  }
}

function replace(file: string, expected: string, text: string) {
  const lock = ".simwren-studio.lock";
  const fd = openSync(lock, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (load(file).revision !== expected) throw new Error("Stale project revision.");
    renameSync(lock, file);
  } catch (error) {
    unlinkSync(lock);
    throw error;
  }
}

type Args = Record<string, unknown>;
function object(properties: Args, optional: string[] = []) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties).filter(key => !optional.includes(key)),
    additionalProperties: false,
  };
}
function fields(description: string, properties: Args = {}, optional?: string[]) {
  return { description, inputSchema: object(properties, optional) };
}
const scene = { type: "string", pattern: "^[A-Za-z0-9_-]{1,32}$" };
const revision = { type: "string", pattern: "^[a-f0-9]{64}$" };
const index = { type: "integer", minimum: 0 };
const axis = { type: "integer", minimum: -1, maximum: 1 };
const direction = { ...object({ x: axis, z: axis }), type: ["object", "null"] };
const maxTicks = 2000;
const read = {
  list_scenes: fields("List scene IDs, names and object counts."),
  list_assets: fields("List shared assets without model payloads."),
  inspect_entity: fields("Inspect one placed object by zero-based index.", { scene, index }),
  validate_project: fields("Check the entire Studio project."),
  playtest: fields("Repeat one solo move for up to 100 ticks.", {
    scene,
    x: axis,
    z: axis,
    ticks: { type: "integer", minimum: 1, maximum: 100 },
  }),
  inspect_scene: fields("Read every field of one level except the model data.", { scene }),
  playtest_moves: fields(
    `Play a list of moves with both players until a win, a loss or the end of the list. Null is no input. Use up to ${maxTicks} ticks in total.`,
    {
      scene,
      moves: {
        type: "array",
        minItems: 1,
        maxItems: 64,
        items: object({
          first: direction,
          second: direction,
          ticks: { type: "integer", minimum: 1, maximum: maxTicks },
        }),
      },
    },
  ),
};
const cell = object({
  x: { type: "integer", minimum: 1, maximum: 19 },
  z: { type: "integer", minimum: 1, maximum: 15 },
});
// The project parser checks the content of these values. The description gives their shape.
function shape(description: string, properties?: Args) {
  const known = properties && { properties, additionalProperties: false };
  return { type: "object", description, ...known };
}
function shapes(maxItems: number, description: string, properties?: Args) {
  return { type: "array", maxItems, items: shape(description, properties) };
}
/** Known keys with any value. The parser refuses other keys here, but does not give their path. */
function keys(names: string, nested: Args = {}): Args {
  return { ...Object.fromEntries(names.split(" ").map(name => [name, {}])), ...nested };
}
function each(properties: Args) {
  return { type: "array", items: { type: "object", properties, additionalProperties: false } };
}
const optional = {
  exits: shapes(
    128,
    "{x, z, condition: touch|complete, destination: scene ID, spawn: 0|1}",
    keys("x z condition destination spawn"),
  ),
  npc: shape("{x, z, behaviour: idle|patrol|chase|tree, waypoints: [{x, z}], tree?}"),
  rules: shape(
    "{variables: [{name, initial}], handlers: [{on, conditions, actions}]}. on: {x, z, role: switch|trigger|objective, active}, {gems: n}, {caught: true} or {seconds: n}. conditions: {channel, active} or {variable, equals}. actions: {outcome: win|loss}, {channel, active}, {set, value} or {add, amount}.",
    {
      variables: each(keys("name initial")),
      handlers: each({
        on: shape("One event", keys("x z role active gems caught seconds")),
        conditions: each(keys("channel active variable equals")),
        actions: each(keys("outcome channel active set value add amount")),
      }),
    },
  ),
  quest: shape(
    "{scope: shared|individual, objective, branches: [{id, from, choice, objective, when, reward}]}",
    keys("scope objective", { branches: each(keys("id from choice objective when reward")) }),
  ),
  panels: shapes(
    12,
    "{layout: Menu|HUD|Dialogue|Inventory, text, page, when, buttons: [{label, page, item}]}",
    keys("layout text page when", { buttons: each(keys("label page item")) }),
  ),
  appearance: shape(
    "{sun: west|east|north|south, shadows: off|low|standard, fog: clear|mist|dusk, particles: none|snow|fireflies, reduced: boolean}",
  ),
  environment: shape("{ticksPerDay, daysPerSeason, weatherTicks, seed, westWind, eastWind}"),
};
const needed = {
  name: { type: "string", pattern: "^[\\s\\S]{1,64}$" },
  heights: {
    type: "array",
    minItems: 17,
    maxItems: 17,
    description: "Rows from z 0 to 16. Each has the height in metres at x 0 to 20, in steps of 0.25.",
    items: { type: "array", minItems: 21, maxItems: 21, items: { type: "number", minimum: 0, maximum: 3 } },
  },
  objects: shapes(
    128,
    "{asset, x, z, rotation?, scale?, group?, objectId?, role?: dynamic|switch|trigger|door|lift|objective, channel?: 1-8, elevation?} and the settings of a dynamic body.",
  ),
  gems: { type: "array", maxItems: 32, items: cell },
  spawns: { type: "array", minItems: 2, maxItems: 2, items: cell },
};
const parts = { ...needed, ...optional };
const partNames = Object.keys(parts) as (keyof typeof parts)[];
const token = { revision, preview: { type: "string", format: "uuid" } };
const edits = {
  preview_request: fields(
    "Preview one local edit, e.g. 'place pine at 4,3 in #level-1', 'move pine at 2,3 to 4,3' or 'make pine at 2,3 a switch on channel 1'. Review changes before commit.",
    {
      revision,
      request: { type: "string", pattern: "^.{1,512}$" },
    },
  ),
  reject: fields("Discard a matching preview without changing the file.", token),
  preview_move: fields("Validate a grid move for an object and its group. Replaces the pending preview.", {
    revision,
    scene,
    index,
    x: index,
    z: index,
  }),
  commit: fields("Apply the latest preview at its original revision.", token),
  undo: fields("Restore the exact file before this session's most recent commit.", { revision }),
  preview_scene: fields(
    "Preview new values for whole fields of a level, or add a level with a new scene ID. Replaces the pending preview.",
    {
      revision,
      scene,
      set: object(parts, partNames),
      remove: { type: "array", maxItems: 7, items: { type: "string", enum: Object.keys(optional) } },
    },
    ["remove"],
  ),
};

/** A nested value reports its own path, so that the client can correct it. */
function valid(value: unknown, schema: Args, path: string): boolean {
  function check(item: unknown, schema: unknown, path: string) {
    if (!valid(item, schema as Args, path)) throw new Error(`Invalid value at ${path}.`);
  }
  const { type, minimum, maximum = Number.MAX_SAFE_INTEGER } = schema;
  if (!type) return true;
  if (type === "string") {
    if (Array.isArray(schema.enum)) return schema.enum.includes(value);
    return (
      typeof value === "string" &&
      (schema.pattern ? new RegExp(String(schema.pattern)).test(value) : /^[a-f0-9-]{36}$/.test(value))
    );
  }
  if (type === "array") {
    const { minItems = 0, maxItems, items } = schema;
    if (!Array.isArray(value) || value.length < Number(minItems) || value.length > Number(maxItems))
      return false;
    for (const [i, item] of value.entries()) check(item, items, `${path}[${i}]`);
    return true;
  }
  if (type === "integer" || type === "number")
    return (
      typeof value === "number" &&
      (type === "number" || Number.isSafeInteger(value)) &&
      value >= Number(minimum) &&
      value <= Number(maximum)
    );
  if (value === null) return Array.isArray(type) && type.includes("null");
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const { properties, required } = schema as { properties?: Args; required?: string[] };
  if (!properties) return true;
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(properties, key))
      throw new Error(
        `Unknown field ${JSON.stringify(key.slice(0, 64))} in ${path}. Use ${Object.keys(properties).join(", ")}.`,
      );
    check(item, properties[key], `${path}.${key}`);
  }
  for (const key of required ?? [])
    if (!Object.hasOwn(value, key)) throw new Error(`Missing field ${key} in ${path}.`);
  return true;
}

/** The parser ignores unknown object fields. Find the first one, so that a typing error is not saved. */
function ignored(input: unknown, parsed: unknown, path: string): string | undefined {
  if (!input || typeof input !== "object") return;
  for (const [key, item] of Object.entries(input)) {
    const next = Array.isArray(input) ? `${path}[${key}]` : `${path}.${key.slice(0, 64)}`;
    if (!parsed || !Object.hasOwn(parsed, key)) return next;
    const found = ignored(item, (parsed as Args)[key], next);
    if (found) return found;
  }
}

function counts(level: Project["levels"][number]) {
  return {
    objects: level.objects.length,
    gems: level.gems.length,
    exits: level.exits?.length ?? 0,
    rules: level.rules?.handlers.length ?? 0,
    panels: level.panels?.length ?? 0,
    branches: level.quest?.branches.length ?? 0,
  };
}

// Keep extension fields in the source document. Refuse ambiguous JSON (duplicate keys,
// reordered numeric keys or numbers that cannot round-trip) before any edit.
function editable(text: string) {
  const raw = JSON.parse(text);
  const compact = text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, token =>
    token.startsWith('"') ? JSON.stringify(JSON.parse(token)) : "",
  );
  if (JSON.stringify(raw) !== compact) throw new Error("Cannot safely round-trip project JSON.");
  return raw;
}

/** Replace whole fields of one level in the source text. Validate the entire project. */
function editScene(text: string, project: Project, id: string, set: Args, remove: string[]) {
  const both = remove.find(key => Object.hasOwn(set, key));
  if (both) throw new Error(`Do not set and remove ${both} in one call.`);
  const raw = editable(text);
  const index = project.levels.findIndex(level => level.id === id);
  const prior = project.levels[index];
  let source: Args;
  if (prior) source = raw.version === 1 ? raw : raw.levels[index];
  else {
    if (raw.version === 1)
      throw new Error(
        `Unknown scene ${id}. This file holds a single level, level-1, and cannot take another. Export a project from Studio to add levels.`,
      );
    const missing = Object.keys(needed).filter(key => !Object.hasOwn(set, key));
    if (missing.length)
      throw new Error(`Unknown scene ${id}. To add it as a new level, also set ${missing.join(", ")}.`);
    source = { id };
    raw.levels.push(source);
  }
  const original = { ...source };
  Object.assign(source, set);
  for (const key of remove) delete source[key];
  const after = readProject(JSON.stringify(raw)).levels.at(prior ? index : -1);
  if (!after) throw new Error("Unknown level ID");
  // The parser omits an empty list of exits.
  const lost = ignored(set, { exits: [], ...after }, "set");
  if (lost) throw new Error(`Unknown field ${lost}.`);
  const changed = partNames.filter(key => JSON.stringify(prior?.[key]) !== JSON.stringify(after[key]));
  if (!changed.length) throw new Error("Scene unchanged.");
  // An equal value keeps its source, with any extension fields.
  for (const key of partNames) {
    if (changed.includes(key)) continue;
    if (Object.hasOwn(original, key)) source[key] = original[key];
    else delete source[key];
  }
  const next = JSON.stringify(raw);
  // A kept source can be longer than the equal value. Check the size limit again.
  readProject(next);
  return {
    text: next,
    changed,
    before: prior ? counts(prior) : null,
    after: counts(after),
  };
}

type Run = { first: Move | null; second: Move | null; ticks: number };
function playMoves(project: Project, start: string, moves: Run[]) {
  if (moves.reduce((sum, move) => sum + move.ticks, 0) > maxTicks)
    throw new Error(`Use at most ${maxTicks} ticks in total.`);
  // One entry for each rule keeps the result small.
  const fired = new Map<string, { scene: string; rule: number; tick: number; count: number }>();
  let ticks = 0;
  const game = projectGame({ ...project, start }, false, rule => {
    const scene = state.checkpoint?.level ?? start;
    const entry = fired.get(`${scene} ${rule}`);
    if (entry) entry.count++;
    else fired.set(`${scene} ${rule}`, { scene, rule, tick: ticks + 1, count: 1 });
  });
  let state = game.initial();
  for (const { first, second, ticks: length } of moves)
    for (let i = 0; i < length && !finished(state); i++) {
      state = game.step(state, [first, second]);
      ticks++;
    }
  return {
    ticks,
    scene: state.checkpoint?.level ?? start,
    players: state.players,
    collected: state.collected.filter(Boolean).length,
    won: state.won,
    lost: state.custom?.lost ?? false,
    unlocked: state.checkpoint?.unlocked ?? false,
    fired: [...fired.values()],
  };
}

export function session(file: string, writable: boolean) {
  load(file);
  const tools = Object.entries(writable ? { ...read, ...edits } : read).map(([name, spec]) => ({
    name,
    ...spec,
  }));
  let pending: { preview: string; revision: string; text: string } | undefined;
  let undo: { revision: string; text: string } | undefined;
  function call(name: string, args: Args) {
    const spec = tools.find(tool => tool.name === name)?.inputSchema;
    if (
      !spec?.required.every(key => Object.hasOwn(args, key)) ||
      !Object.keys(args).every(
        key => Object.hasOwn(spec.properties, key) && valid(args[key], spec.properties[key] as Args, key),
      )
    )
      throw new Error("Unknown tool or invalid arguments.");
    if (name === "reject") {
      if (!pending || pending.revision !== args.revision || pending.preview !== args.preview)
        throw new Error("No matching edit.");
      const { revision } = pending;
      pending = undefined;
      return { revision, rejected: true };
    }
    const { text, revision, project } = load(file);
    if (args.revision !== undefined && args.revision !== revision) throw new Error("Stale project revision.");
    switch (name) {
      case "validate_project":
        return { revision, valid: true };
      case "list_scenes":
        return {
          revision,
          start: project.start,
          scenes: project.levels.map(({ id, name, objects }) => ({ id, name, count: objects.length })),
        };
      case "list_assets":
        return {
          revision,
          assets: project.assets.map(({ id, color, width, height, depth }) => ({
            id,
            color,
            width,
            height,
            depth,
          })),
        };
      case "commit":
      case "undo": {
        const change = name === "undo" ? undo : pending;
        if (
          !change ||
          change.revision !== revision ||
          (name === "commit" && args.preview !== pending?.preview)
        )
          throw new Error("No matching edit.");
        const next = digest(change.text);
        replace(file, revision, change.text);
        undo = name === "commit" ? { revision: next, text } : undefined;
        pending = undefined;
        return { revision: next };
      }
    }
    if (name === "playtest") {
      projectLevel(project, args.scene as string);
      const game = projectGame({ ...project, start: args.scene as string }, true);
      const move = { x: args.x, z: args.z };
      if (!game.accepts(move)) throw new Error("Invalid move.");
      let state = game.initial(),
        ticks = 0;
      const inputs = Array.from({ length: game.slots }, (_, i) => (i === 0 ? move : null));
      while (ticks < Number(args.ticks) && !state.won && !state.custom?.lost) {
        state = game.step(state, inputs);
        ticks++;
      }
      return {
        revision,
        ticks,
        scene: state.checkpoint?.level ?? args.scene,
        player: state.players[0],
        won: state.won,
        lost: state.custom?.lost ?? false,
        collected: state.collected.filter(Boolean).length,
      };
    }
    if (name === "inspect_entity") {
      const entity = projectLevel(project, args.scene as string).objects[Number(args.index)];
      if (!entity) throw new Error("Unknown object index.");
      return { revision, entity };
    }
    if (name === "inspect_scene") {
      const level = project.levels.find(({ id }) => id === args.scene);
      if (!level) throw new Error("Unknown level ID");
      return { revision, start: project.start, scene: level };
    }
    if (name === "playtest_moves") {
      projectLevel(project, args.scene as string);
      return { revision, ...playMoves(project, args.scene as string, args.moves as Run[]) };
    }
    if (name === "preview_scene") {
      const { text: next, ...result } = editScene(
        text,
        project,
        args.scene as string,
        args.set as Args,
        (args.remove as string[] | undefined) ?? [],
      );
      const preview = randomUUID();
      pending = { preview, revision, text: next };
      return { revision, preview, scene: args.scene, ...result, valid: true };
    }
    const edit =
      name === "preview_request"
        ? localRequest(project, String(args.request))
        : {
            kind: "move" as const,
            scene: args.scene as string,
            index: Number(args.index),
            x: Number(args.x),
            z: Number(args.z),
          };
    const level = projectLevel(project, edit.scene);
    const { scene, index: i } = edit;
    const before = level.objects[i] ?? null;
    if (!before && edit.kind !== "place") throw new Error("Unknown object index.");
    const raw = editable(text);
    const source = raw.version === 1 ? raw : raw.levels[project.levels.findIndex(l => l.id === scene)];
    let prefabOverride: { group: string; member: number; added: string[] } | undefined;
    if (edit.kind === "place") source.objects.push(edit.object);
    else if (edit.kind === "mechanic") {
      const target = source.objects[i];
      const fields: string[] = [];
      function set(key: string, value: unknown) {
        if (target[key] === value) return;
        target[key] = value;
        fields.push(key);
      }
      if (before?.role !== edit.role) {
        if (before?.role === "dynamic") {
          for (const key of [
            "gravity",
            "shape",
            "bounce",
            "mass",
            "friction",
            "impulseX",
            "impulseZ",
            "joint",
            "anchorX",
            "anchorZ",
            "limit",
            "breakImpulse",
          ])
            set(key, undefined);
        }
        set("elevation", edit.role === "lift" ? 2 : undefined);
      }
      set("role", edit.role);
      set("channel", edit.channel);
      const group = before?.group;
      if (group && raw.version !== 1) {
        const sceneIndex = project.levels.findIndex(l => l.id === scene);
        const instance = project.levels[sceneIndex]?.instances?.findIndex(l => l.group === group) ?? -1;
        if (instance >= 0) {
          const member = level.objects.slice(0, i).filter(o => o.group === group).length;
          const keys: string[] = source.instances[instance].overrides[member];
          const added = fields.filter(k => !keys.includes(k));
          keys.push(...added);
          prefabOverride = { group, member, added };
        }
      }
    } else if (before) {
      const draft = structuredClone(level);
      transform(draft, before, { x: edit.x, z: edit.z }, "move");
      draft.objects.forEach(({ x, z }, index) => {
        const prior = level.objects[index];
        if (prior && (prior.x !== x || prior.z !== z)) Object.assign(source.objects[index], { x, z });
      });
    }
    const next = JSON.stringify(raw);
    const validated = projectLevel(readProject(next), scene);
    const changes = validated.objects.flatMap((obj, index) => {
      const prior = level.objects[index] ?? null;
      return JSON.stringify(prior) === JSON.stringify(obj) ? [] : [{ index, before: prior, after: obj }];
    });
    if (!changes.length)
      throw new Error(edit.kind === "move" ? "Position unchanged." : "Mechanic unchanged.");
    const preview = randomUUID();
    pending = { preview, revision, text: next };
    return {
      revision,
      preview,
      scene,
      index: i,
      before,
      after: validated.objects[i],
      changes,
      valid: true,
      ...(prefabOverride ? { prefabOverride } : {}),
      affectedAssets: [...new Set(changes.map(change => change.after.asset))],
    };
  }
  return { tools, call };
}
