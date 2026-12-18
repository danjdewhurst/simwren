import type { BehaviourTree, Cell } from "../../src/level3d.ts";
import type { State } from "./game.ts";

// Symmetric diagonal movement can differ by a few floating-point steps.
const tolerance = 1e-10;

type Branch = BehaviourTree["branches"][number];
type Contact = Cell & { age: number };
export type Decision = {
  memory: (Contact | null)[];
  relationships: number[];
  checked: number;
  branch: number | "fallback" | "budget";
  target: number | null;
  action: Branch["action"];
};

export function initialDecision(tree: BehaviourTree): Decision {
  return {
    memory: [null, null],
    relationships: tree.factions.map(f => tree[f]),
    checked: 0,
    branch: "fallback",
    target: null,
    action: "patrol",
  };
}

// Segment vs axis-aligned footprint, including grazing contacts.
export function occludes(a: Cell, b: Cell, box: Cell & { width: number; depth: number }) {
  let near = 0,
    far = 1;
  for (const axis of ["x", "z"] as const) {
    const half = (axis === "x" ? box.width : box.depth) / 2;
    const offset = box[axis] - a[axis],
      delta = b[axis] - a[axis];
    if (delta === 0) {
      if (Math.abs(offset) > half) return false;
      continue;
    }
    const left = (offset - half) / delta,
      right = (offset + half) / delta;
    near = Math.max(near, Math.min(left, right));
    far = Math.min(far, Math.max(left, right));
  }
  return near <= far;
}

export function decide(
  tree: BehaviourTree,
  npc: NonNullable<State["npc"]>,
  state: State,
  previous: Cell[],
  visible: (p: Cell) => boolean,
) {
  const decision = npc.decision ?? initialDecision(tree);
  npc.decision = decision;
  const distance = (p: Cell) => Math.hypot(p.x - npc.x, p.z - npc.z);
  const senses = state.players.map((p, i) => {
    const old = decision.memory[i],
      before = previous[i];
    const d = distance(p);
    const sight = !!state.joined[i] && tree.sight > 0 && d <= tree.sight + tolerance && visible(p);
    const hearing =
      !!state.joined[i] &&
      tree.hearing > 0 &&
      d <= tree.hearing + tolerance &&
      !!before &&
      (before.x !== p.x || before.z !== p.z);
    decision.memory[i] =
      sight || hearing
        ? { x: p.x, z: p.z, age: 0 }
        : state.joined[i] && old && old.age < tree.memory
          ? { ...old, age: old.age + 1 }
          : null;
    return { sight, hearing, memory: !sight && !hearing };
  });
  decision.checked = 0;
  decision.target = null;
  // Priority selector. One budget unit checks a complete sequence against both slots.
  for (const branch of tree.branches) {
    if (decision.checked === tree.budget) {
      decision.branch = "budget";
      decision.action = "wait";
      return decision;
    }
    decision.checked++;
    let best = Infinity;
    for (const [i, contact] of decision.memory.entries()) {
      if (!contact || !senses[i]?.[branch.sense]) continue;
      const score = decision.relationships[i] ?? 0;
      const attitude = score < 0 ? "hostile" : score > 0 ? "friendly" : "neutral";
      if (branch.attitude !== "any" && branch.attitude !== attitude) continue;
      const d = distance(contact);
      if (d < best - tolerance) {
        best = d;
        decision.target = i;
      }
    }
    const slot = decision.target;
    if (slot === null) continue;
    decision.branch = decision.checked;
    decision.action = branch.action;
    decision.relationships[slot] = Math.max(
      -10,
      Math.min(10, (decision.relationships[slot] ?? 0) + branch.change),
    );
    return decision;
  }
  decision.branch = "fallback";
  decision.action = "patrol";
  return decision;
}
