import { type Cell, compileLevel, type Level } from "../../src/level3d.ts";
import { radius } from "../../src/world3d.ts";
import { projectLevel, type Project } from "../../src/project3d.ts";
import { projectGame, createGame, type Move, type State } from "./game.ts";

// Overestimate accessible space. Keep every partially walkable square, including
// edge contacts. This graph may disprove a route but can never certify one.
type Exits = NonNullable<Project["levels"][number]["exits"]>;
function barriers(level: Level, spawns: Cell[], world: ReturnType<typeof compileLevel>, exits: Exits) {
  const flat = level.heights.every(row => row.every(h => h === level.heights[0]?.[0]));
  const solid =
    flat &&
    !level.objects.some(
      (o, i) =>
        o.role === "lift" ||
        o.joint === "suspension" ||
        (!o.role && (world.placements[i]?.top ?? 0) <= (level.heights[0]?.[0] ?? 0) + radius + 1e-6),
    );
  const power = new Set<number>();
  const handlers = level.rules?.handlers.map(({ on, ...h }) => ({
    ...h,
    // Gems, the NPC and the timer have no cell. Assume that their events can always fire.
    always: !("x" in on),
    source: "x" in on ? level.objects.findIndex(o => o.x === on.x && o.z === on.z) : -1,
  }));
  // Treat reachable sources as repeatable. Ignore variable tests, negative
  // conditions and event order so the closure includes all real activations.
  function enabled(h: NonNullable<typeof handlers>[number]) {
    return (
      h.always ||
      (accessible(h.source) &&
        h.conditions.every(c => !("channel" in c) || !c.active || power.has(c.channel)))
    );
  }
  const movable = level.objects.some(o => o.role === "dynamic");
  const locked = (i: number) =>
    level.objects[i]?.role === "door" && !power.has(level.objects[i]?.channel ?? 1);
  const scale = 16,
    w = 20 * scale,
    n = w * 16 * scale;
  function flood() {
    const grid = new Uint8Array(n);
    const queue = new Int32Array(n);
    let count = 0;
    for (let i = 0; i < n; i++) {
      const x = ((i % w) + 0.5) / scale,
        z = (Math.floor(i / w) + 0.5) / scale;
      if (Math.min(x, 20 - x, z, 16 - z) + 0.5 / scale < radius) grid[i] = 1;
    }
    for (const [i, b] of world.placements.entries()) {
      if (!locked(i) && !(solid && !level.objects[i]?.role)) continue;
      const dx = b.width / 2 + radius - 1e-6,
        dz = b.depth / 2 + radius - 1e-6;
      for (
        let z = Math.max(0, Math.ceil((b.z - dz) * scale));
        z < Math.min(16 * scale, Math.floor((b.z + dz) * scale));
        z++
      )
        grid.fill(
          1,
          z * w + Math.max(0, Math.ceil((b.x - dx) * scale)),
          z * w + Math.min(w, Math.floor((b.x + dx) * scale)),
        );
    }
    function visit(i: number) {
      if (grid[i] === 0) {
        grid[i] = 2;
        queue[count++] = i;
      }
    }
    for (const p of spawns) visit(p.z * scale * w + p.x * scale);
    for (let j = 0; j < count; j++) {
      const i = queue[j] as number;
      visit(i + 1);
      visit(i - 1);
      visit(i + w);
      visit(i - w);
    }
    return (p: Cell, dx: number, dz: number) => {
      for (
        let z = Math.max(0, Math.floor((p.z - dz) * scale));
        z <= Math.min(16 * scale - 1, Math.floor((p.z + dz) * scale));
        z++
      )
        for (
          let x = Math.max(0, Math.floor((p.x - dx) * scale));
          x <= Math.min(w - 1, Math.floor((p.x + dx) * scale));
          x++
        )
          if (grid[z * w + x] === 2) return true;
      return false;
    };
  }
  let reachable = flood();
  function accessible(i: number) {
    const b = world.placements[i];
    if (movable && level.objects[i]?.role === "trigger") return true;
    return b && reachable(b, b.width / 2 + radius, b.depth / 2 + radius);
  }
  for (;;) {
    const previous = power.size;
    level.objects.forEach((o, i) => {
      if ((o.role === "switch" || o.role === "trigger") && accessible(i)) power.add(o.channel ?? 1);
    });
    for (const h of handlers ?? [])
      if (enabled(h)) for (const a of h.actions) if ("channel" in a && a.active) power.add(a.channel);
    if (power.size === previous) break;
    reachable = flood();
  }
  const locks = level.objects.filter((_, i) => locked(i));
  const blocked: Cell[] = level.rules ? [] : level.gems.filter(g => !reachable(g, 0.55, 0.55));
  if (!level.rules)
    level.objects.forEach((o, i) => {
      if (o.role === "objective" && !accessible(i)) blocked.push(o);
    });
  const winHandlers = handlers?.filter(h => h.actions.some(a => "outcome" in a && a.outcome === "win"));
  const wins = winHandlers?.filter(enabled).map(h => h.source);
  const noWin = winHandlers && !winHandlers.some(enabled);
  if (noWin)
    for (const { source: i } of winHandlers ?? []) {
      const o = level.objects[i];
      if (o) blocked.push(o);
    }
  const gates = exits.filter(g => reachable(g, 0.45, 0.45));
  if (gates.some(g => g.condition === "touch")) return { locks, blocked: [], noWin: false, wins: undefined };
  if (exits.length && !gates.length) blocked.push(...exits);
  return { locks, blocked, noWin, wins };
}

type Frame = (Move | null)[];
type Node = { state: State; parent?: Node; frame: Frame; ticks: number; score: number };
function path(node: Node) {
  const frames: Frame[] = [];
  for (let p: Node | undefined = node; p?.parent; p = p.parent)
    for (let i = 0; i < p.ticks; i++) frames.push(p.frame.map(move => move && { ...move }));
  return frames.reverse();
}
const moves: Move[] = [];
for (const x of [1, 0, -1]) for (const z of [0, 1, -1]) if (x || z) moves.push({ x, z });

export function analyseProjectRoutes(project: Project, budget = 4000) {
  const level = projectLevel(project);
  const exits = project.levels.find(l => l.id === project.start)?.exits;
  return exits?.length
    ? searchRoutes(level, budget, projectGame(project), exits)
    : analyseRoutes(level, budget);
}
export function analyseRoutes(level: Level, budget = 4000) {
  return searchRoutes(level, budget, createGame(level), []);
}
function searchRoutes(level: Level, budget: number, game: ReturnType<typeof projectGame>, exits: Exits) {
  if (!Number.isInteger(budget) || budget < 1 || budget > 50000)
    throw new RangeError("Use 1–50000 ticks per search");
  const world = compileLevel(level);
  const { locks, blocked, noWin, wins } = barriers(level, level.spawns, world, exits);
  const first = game.initial();
  // Contact resolution can scan every body for every moving box.
  const bodies = level.objects.filter(o => o.role === "dynamic").length;
  const tickLimit = Math.min(budget, Math.floor(500000 / Math.max(1, bodies * level.objects.length)));
  const impossible = !!noWin || blocked.length > 0;
  const gemGoal = Math.max(0, ...(level.rules?.handlers.map(h => ("gems" in h.on ? h.on.gems : 0)) ?? []));
  const targets = level.objects.flatMap((o, i) =>
    o.role === "objective" || o.role === "switch" || o.role === "trigger" ? [{ o, i }] : [],
  );
  function search(slots: number[]) {
    let ticks = 0;
    let trap: { frames: Frame[]; cells: Cell[] } | undefined;
    const proof =
      slots.length === 1
        ? barriers(
            level,
            level.spawns.filter((_, i) => slots.includes(i)),
            world,
            exits,
          )
        : { locks, blocked, noWin };
    if (proof.noWin || proof.blocked.length)
      return {
        status: "impossible",
        ticks,
        slots,
        frames: [],
        trap,
        blocked: proof.blocked,
        locks: proof.locks,
      };
    const frames: Frame[] = slots.flatMap(slot =>
      moves.map(move => (slot === 0 ? [move, null] : [null, move])),
    );
    if (slots.length === 2) for (const move of moves) frames.push([move, move]);
    frames.push([null, null]);
    const queue: Node[] = [{ state: first, score: 0, frame: [], ticks: 0 }];
    const seen = new Set<string>();
    while (queue.length && ticks < tickLimit) {
      const parent = queue.pop();
      if (!parent) break;
      for (const frame of frames) {
        let state = parent.state;
        for (let t = 1; t <= 4 && ticks < tickLimit; t++) {
          state = game.step(state, frame);
          ticks++;
          const node = { state, parent, frame, ticks: t, score: 0 };
          if (state.won || state.checkpoint?.level !== first.checkpoint?.level)
            return { status: "solved", ticks, slots, frames: path(node), trap, locks: proof.locks };
          if (state.custom?.lost) break;
          // Objective events fire once. If all possible win events have fired
          // without success, no future command (including a second player) can win.
          if (
            !state.checkpoint?.unlocked &&
            wins?.every(i => level.objects[i]?.role === "objective" && state.objects[i]?.active)
          ) {
            trap ??= { frames: path(node), cells: level.objects.filter((_, i) => wins.includes(i)) };
            break;
          }
          if (t !== 4) continue;
          // The calendar cannot affect movement or objectives. A wait must not create a new route.
          // The same applies to the clock of a timer rule. A pruned wait can only hide a route.
          const key = JSON.stringify({
            ...state,
            environment: undefined,
            custom: state.custom && { ...state.custom, ticks: undefined },
          });
          if (seen.has(key)) continue;
          seen.add(key);
          const gems = !level.rules || state.collected.filter(Boolean).length < gemGoal;
          const goals: Cell[] = gems ? level.gems.filter((_, i) => !state.collected[i]) : [];
          for (const { o, i } of targets) if (!state.objects[i]?.active) goals.push(o);
          if (state.checkpoint?.unlocked) goals.length = 0;
          for (const exit of exits)
            if (exit.condition === "touch" || state.checkpoint?.unlocked) goals.push(exit);
          const distance = Math.min(
            32,
            ...slots.map(slot => {
              const p = state.players[slot];
              return p ? Math.min(...goals.map(g => Math.hypot(g.x - p.x, g.z - p.z))) : 32;
            }),
          );
          node.score = (state.checkpoint?.unlocked ? 0 : goals.length * 40) + distance;
          let at = queue.length;
          while (at && (queue[at - 1]?.score ?? 0) < node.score) at--;
          queue.splice(at, 0, node);
        }
      }
    }
    return { status: "unknown", ticks, slots, frames: [], trap, locks: proof.locks };
  }
  const routes = [[0], [1], [0, 1]].map(search);
  const status = impossible ? "impossible" : routes.some(r => r.status === "solved") ? "solved" : "unknown";
  return {
    status,
    budget,
    tickLimit,
    locks,
    blocked,
    reason: noWin ? "No reachable win event" : blocked.length ? "Unreachable required cells" : undefined,
    routes,
  };
}
