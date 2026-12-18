import type { Cell, Level, Placement } from "../../src/level3d.ts";

/** Transform a detached draft. The caller validates the complete edit before commit. */
export function transform(level: Level, from: Cell, to: Cell, action: "move" | "duplicate" | "rotate") {
  const match = (p: Cell) => p.x === from.x && p.z === from.z;
  const source = level.objects.find(match);
  if (!source) {
    const marker = [...level.gems, ...level.spawns].find(match);
    if (!marker || action !== "move") throw new Error("Select an item first.");
    Object.assign(marker, to);
    return;
  }
  const members = source.group ? level.objects.filter(p => p.group === source.group) : [source];
  let group = source.group;
  if (action === "duplicate" && group) {
    let i = 1;
    while (level.objects.some(p => p.group === "copy_" + i)) i++;
    group = "copy_" + i;
  }
  const { x, z } = from;
  for (const member of members) {
    const target: Placement = action === "duplicate" ? { ...member } : member;
    if (action === "rotate") {
      const dx = target.x - x;
      target.x = x + target.z - z;
      target.z = z - dx;
      target.rotation = ((target.rotation ?? 0) + 90) % 360;
    } else {
      target.x += to.x - x;
      target.z += to.z - z;
      if (action === "duplicate") {
        delete target.objectId;
        if (group) target.group = group;
        level.objects.push(target);
      }
    }
  }
}
