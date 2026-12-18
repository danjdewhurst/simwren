import type { Project } from "../../src/project3d.ts";

// This local provider can only propose one operation. It has no file access.
export function localRequest(project: Project, request: string) {
  const parts = /^(.*?[0-9]) in (.+)$/i.exec(request.trim());
  const command = parts?.[1] ?? request.trim();
  const target = parts?.[2]?.trim();
  const scenes = project.levels.filter(
    level =>
      !target ||
      (target.startsWith("#")
        ? level.id === target.slice(1)
        : [level.name, level.id].some(value => value.trim().toLowerCase() === target.toLowerCase())),
  );
  const [level] = scenes;
  if (!level || scenes.length !== 1)
    throw new Error(
      "Specify one scene with 'in #ID'. Choices: " +
        (scenes.length ? scenes : project.levels).map(l => `#${l.id}`).join(", "),
    );

  const place = /^(?:place|add) (?:an? )?([\w-]+) at (\d+), *(\d+)$/i.exec(command);
  const move = /^move (?:the )?([\w-]+)(?: at (\d+), *(\d+))? to (\d+), *(\d+)$/i.exec(command);
  const mechanic =
    /^make (?:the )?([\w-]+)(?: at (\d+), *(\d+))? (?:an? )?(switch|trigger|door|lift) on channel (\d+)$/i.exec(
      command,
    );
  const match = place ?? move ?? mechanic;
  const asset = match?.[1];
  if (!match || !asset)
    throw new Error(
      "Try 'place a pine at 4,3', 'move pine at 2,3 to 4,3' or 'make pine at 2,3 a switch on channel 1'.",
    );
  if (!project.assets.some(model => model.id === asset))
    throw new Error("Unknown model. Use an exact ID from list_assets.");
  const scene = level.id;
  if (place)
    return {
      kind: "place",
      scene,
      index: level.objects.length,
      object: { asset, x: Number(place[2]), z: Number(place[3]) },
    } as const;
  const candidates = level.objects.flatMap((obj, index) =>
    obj.asset === asset &&
    (match[2] === undefined || (obj.x === Number(match[2]) && obj.z === Number(match[3])))
      ? [{ index, obj }]
      : [],
  );
  const [selected] = candidates;
  if (!selected) throw new Error("No matching object. Check the model ID and source cell.");
  if (candidates.length > 1)
    throw new Error(
      "Specify one source cell: " + candidates.map(({ obj }) => `${asset} at ${obj.x},${obj.z}`).join("; "),
    );
  const index = selected.index;
  if (move) return { kind: "move", scene, index, x: Number(move[4]), z: Number(move[5]) } as const;
  return {
    kind: "mechanic",
    scene,
    index,
    role: match[4]?.toLowerCase(),
    channel: Number(match[5]),
  } as const;
}
