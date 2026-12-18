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
import { projectLevel, readProject } from "../../src/project3d.ts";
import { projectGame } from "./game.ts";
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
function fields(description: string, properties: Args = {}) {
  return {
    description,
    inputSchema: {
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  };
}
const scene = { type: "string", pattern: "^[A-Za-z0-9_-]{1,32}$" };
const revision = { type: "string", pattern: "^[a-f0-9]{64}$" };
const index = { type: "integer", minimum: 0 };
const axis = { type: "integer", minimum: -1, maximum: 1 };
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
};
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
};

function valid(value: unknown, schema: Args) {
  if (schema.type === "string")
    return (
      typeof value === "string" &&
      (schema.pattern ? new RegExp(String(schema.pattern)).test(value) : /^[a-f0-9-]{36}$/.test(value))
    );
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= Number(schema.minimum) &&
    value <= Number(schema.maximum ?? Number.MAX_SAFE_INTEGER)
  );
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
      !spec ||
      Object.keys(args).length !== spec.required.length ||
      !spec.required.every(key => Object.hasOwn(args, key) && valid(args[key], spec.properties[key] as Args))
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
