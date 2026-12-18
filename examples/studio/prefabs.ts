import type { Cell, Placement } from "../../src/level3d.ts";
import { parseProject, type Project } from "../../src/project3d.ts";
import type { Workspace } from "./workspace.ts";

type Scene = Project["levels"][number];
type Link = NonNullable<Scene["instances"]>[number];
type Field = Link["overrides"][number][number];
type Edit =
  | { action: "save"; name: string }
  | { action: "place"; name: string; independent: boolean }
  | { action: "duplicate"; to: Cell; independent: boolean }
  | { action: "detach" | "reset" | "erase" }
  | { action: "override" | "update"; changes: Partial<Pick<Placement, Field>> };

export function selection({ project, active }: Workspace, cell?: Cell) {
  const scene = project.levels.find(l => l.id === active);
  if (!scene) throw new Error("Choose a level");
  const object = scene.objects.find(o => o.x === cell?.x && o.z === cell.z);
  const link = scene.instances?.find(l => l.group === object?.group);
  const members = object?.group
    ? scene.objects.filter(o => o.group === object.group)
    : object
      ? [object]
      : [];
  return { scene, object, link, members, index: object ? members.indexOf(object) : -1 };
}

function circuit(p: Placement) {
  return p.role === "trigger" || p.role === "door" || p.role === "switch" || p.role === "lift"
    ? (p.channel ?? 1)
    : undefined;
}
function usedChannels(scene: Scene, pending = new Set<Placement>()) {
  const used = new Set(scene.objects.filter(o => !pending.has(o)).map(o => circuit(o) ?? o.channel));
  for (const handler of scene.rules?.handlers ?? [])
    for (const item of [...handler.conditions, ...handler.actions])
      if ("channel" in item) used.add(item.channel);
  return used;
}
function freeChannel(used: Set<number | undefined>) {
  const channel = [1, 2, 3, 4, 5, 6, 7, 8].find(n => !used.has(n));
  if (!channel) throw new Error("No free channel. Choose shared channels or free a channel.");
  used.add(channel);
  return channel;
}
function isolate(scene: Scene, objects: Placement[], link: Link, template: Placement[]) {
  link.independent = true;
  const used = usedChannels(scene);
  const mapping = new Map<number, number>();
  objects.forEach((obj, i) => {
    const source = circuit(obj);
    if (!source) {
      // Duplicates must not revive a dormant local override on the original circuit.
      const keys = link.overrides[i];
      if (keys?.includes("channel")) {
        keys.splice(keys.indexOf("channel"), 1);
        Object.assign(obj, { channel: template[i]?.channel });
      }
      return;
    }
    let channel = mapping.get(source);
    if (!channel) {
      channel = freeChannel(used);
      mapping.set(source, channel);
    }
    obj.channel = channel;
    const keys = link.overrides[i];
    if (keys && !keys.includes("channel")) keys.push("channel");
  });
}

export function editPrefab(workspace: Workspace, cell: Cell, edit: Edit): Workspace {
  const next = structuredClone(workspace);
  const { project } = next;
  const { scene, object, link, members, index } = selection(next, cell);
  let id = 1;
  while (scene.objects.some(o => o.group === "instance_" + id)) id++;
  const group = "instance_" + id;
  if (edit.action === "save") {
    if (!object || link) throw new Error("Select an ordinary object or group first.");
    object.group ??= group;
    const objects = members.map(({ group: _group, objectId: _id, ...rest }) => rest);
    project.prefabs ??= [];
    project.prefabs.push({ name: edit.name, objects });
    scene.instances ??= [];
    scene.instances.push({ name: edit.name, group: object.group, overrides: objects.map(() => []) });
  } else if (edit.action === "place" || edit.action === "duplicate") {
    const name = edit.action === "place" ? edit.name : link?.name;
    const prefab = project.prefabs?.find(p => p.name === name);
    if (!prefab) throw new Error("Choose a prefab first.");
    const copy = edit.action === "duplicate";
    const source = copy ? members : prefab.objects;
    const anchor = copy ? object : source[0];
    if (!anchor) throw new Error("Missing prefab anchor");
    const to = edit.action === "place" ? cell : edit.to;
    const objects = source.map(({ objectId: _id, ...p }) => ({
      ...p,
      group,
      x: p.x + to.x - anchor.x,
      z: p.z + to.z - anchor.z,
    }));
    const instance = {
      name: prefab.name,
      group,
      overrides: copy && link ? structuredClone(link.overrides) : objects.map(() => []),
    };
    if (edit.independent) isolate(scene, objects, instance, prefab.objects);
    scene.objects.push(...objects);
    scene.instances ??= [];
    scene.instances.push(instance);
  } else {
    if (!object || !link) throw new Error("Select a prefab instance.");
    const template = project.prefabs?.find(p => p.name === link.name);
    const base = template?.objects[index];
    const keys = link.overrides[index];
    if (!template || !base || !keys) throw new Error("Missing prefab member");
    if (edit.action === "detach" || edit.action === "erase") {
      scene.instances = scene.instances?.filter(l => l !== link);
      if (edit.action === "erase") scene.objects = scene.objects.filter(p => p.group !== link.group);
    } else if (edit.action === "reset") {
      for (const key of keys) Object.assign(object, { [key]: base[key] });
      keys.length = 0;
    } else if ("changes" in edit) {
      const previousCircuit = circuit(base);
      for (const key of Object.keys(edit.changes) as Field[]) {
        const change = { [key]: edit.changes[key] };
        if (edit.action === "override") {
          Object.assign(object, change);
          if (!keys.includes(key)) keys.push(key);
        } else {
          Object.assign(base, change);
          for (const level of project.levels)
            for (const instance of level.instances ?? []) {
              if (instance.name !== link.name || instance.overrides[index]?.includes(key)) continue;
              const member = level.objects.filter(o => o.group === instance.group)[index];
              if (member) Object.assign(member, change);
            }
        }
      }
      // A template edit can introduce a circuit after the instance was placed.
      const source = circuit(base);
      if (edit.action === "update" && source && !previousCircuit) {
        for (const level of project.levels) {
          const pending = new Map<Placement, { overrides: Field[]; localChannel: number | undefined }>();
          for (const instance of level.instances ?? []) {
            const overrides = instance.overrides[index];
            if (
              !instance.independent ||
              instance.name !== link.name ||
              !overrides ||
              overrides.includes("channel")
            )
              continue;
            const groupMembers = level.objects.filter(o => o.group === instance.group);
            const member = groupMembers[index];
            if (!member || !circuit(member)) continue;
            const channels = new Set<number>();
            template.objects.forEach((obj, i) => {
              const local = groupMembers[i];
              if (i !== index && circuit(obj) === source && local && circuit(local))
                channels.add(local.channel ?? 1);
            });
            if (channels.size > 1)
              throw new Error("Ambiguous prefab circuit. Set an explicit channel first.");
            pending.set(member, { overrides, localChannel: channels.values().next().value });
          }
          const used = usedChannels(level, new Set(pending.keys()));
          for (const [member, { overrides, localChannel }] of pending) {
            member.channel = localChannel ?? freeChannel(used);
            overrides.push("channel");
          }
        }
      }
    }
  }
  return { ...next, project: parseProject(project) };
}
