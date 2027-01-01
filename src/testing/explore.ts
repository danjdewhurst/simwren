import { acceptsCommand, type Game } from "../game.ts";
import { validateJson } from "./trace.ts";

type Frame<Input> = readonly (Input | null)[];

export interface Exploration<State, Input> {
  seed: number;
  maxActions: number;
  timeLimitMs: number;
  objectives: readonly { name: string; progress(state: State): number }[];
  areas(state: State): readonly string[];
  candidates(state: State): readonly Frame<Input>[];
  check?(state: State): string | undefined;
}

interface Visit<State, Input> {
  state: State;
  depth: number;
  areas: readonly string[];
  progress: Record<string, number>;
  score: number;
  tie: number;
  via?: { parent: Visit<State, Input>; frame: Frame<Input> };
}

type Outcome =
  { status: "defect"; reason: string } | { status: "complete" | "exhausted" | "action-limit" | "time-limit" };

/** Search public game states by depth, then by total objective progress. */
export function explore<State, Input>(game: Game<State, Input>, plan: Exploration<State, Input>) {
  const { seed, maxActions, timeLimitMs, objectives } = plan;
  if (game.view !== undefined) throw new TypeError("Explore a public game without a private view");
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new RangeError("Use an unsigned 32-bit exploration seed");
  if (![maxActions, timeLimitMs].every(n => Number.isSafeInteger(n) && n >= 0))
    throw new RangeError("Use non-negative integer action and millisecond limits");
  const names = new Set(objectives.map(o => o.name));
  if (!names.size || names.size !== objectives.length || objectives.some(o => !o.name.trim()))
    throw new Error("Give each exploration objective a unique non-empty name");

  const deadline = performance.now() + timeLimitMs;
  let random = seed;
  let actions = 0;
  const seen = new Set<string>();
  const visited = new Set<string>();
  const stuck: { depth: number; areas: readonly string[] }[] = [];

  function visit(state: State, depth: number, via?: Visit<State, Input>["via"]): Visit<State, Input> {
    const areas = plan.areas(state);
    for (const area of areas) visited.add(area);
    const progress = Object.fromEntries(
      objectives.map(o => {
        const value = o.progress(state);
        if (!Number.isFinite(value) || value < 0 || value > 1)
          throw new RangeError(`Return progress from 0 to 1 for ${o.name}`);
        return [o.name, value];
      }),
    );
    const score = Object.values(progress).reduce((a, b) => a + b, 0);
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return { state, depth, areas, progress, score, tie: random, via };
  }

  const initial = game.initial();
  validateJson(initial, "$.initialState");
  seen.add(JSON.stringify(initial));
  let best = visit(initial, 0);
  function report(outcome: Outcome, node = best) {
    const frames: Frame<Input>[] = [];
    const { progress } = node;
    while (node.via) {
      frames.push(node.via.frame);
      node = node.via.parent;
    }
    return {
      ...outcome,
      seed,
      maxActions,
      timeLimitMs,
      actions,
      states: seen.size,
      visited: [...visited],
      stuck,
      progress,
      frames: frames.reverse(),
    };
  }

  function inspect(node: Visit<State, Input>) {
    const reason = plan.check?.(node.state);
    if (reason !== undefined) return report({ status: "defect", reason }, node);
    if (Object.values(node.progress).every(n => n === 1)) return report({ status: "complete" }, node);
    if (node.score > best.score) best = node;
  }

  function budget() {
    if (actions === maxActions) return report({ status: "action-limit" });
    if (performance.now() >= deadline) return report({ status: "time-limit" });
  }

  const start = inspect(best);
  if (start) return start;
  let layer = [best];
  while (layer.length) {
    const next: Visit<State, Input>[] = [];
    const limit = budget();
    if (limit) return limit;
    layer.sort((a, b) => b.score - a.score || a.tie - b.tie);
    for (const parent of layer) {
      const limit = budget();
      if (limit) return limit;
      const current = JSON.stringify(parent.state);
      let changed = false;
      for (const frame of plan.candidates(parent.state)) {
        const limit = budget();
        if (limit) return limit;
        actions++;
        if (!Array.isArray(frame) || frame.length !== game.slots)
          throw new Error(`Expected ${game.slots} slots at action ${actions}`);
        const inputs: (Input | null)[] = [];
        for (let slot = 0; slot < game.slots && Object.hasOwn(frame, slot); slot++) {
          let input: unknown = frame[slot];
          // Follow the match queue: a live room checks the raw command first and stores the normalized one.
          if (input !== null) {
            if (game.normalizeInput) {
              if (!game.accepts(input)) break;
              input = game.normalizeInput(structuredClone(input));
            }
            if (!acceptsCommand(game, parent.state, slot, input)) break;
          }
          inputs.push(input);
        }
        if (inputs.length < game.slots) continue;
        validateJson(inputs, "$.inputs");
        const state = game.step(parent.state, inputs);
        validateJson(state, "$.state");
        const key = JSON.stringify(state);
        if (key !== current) changed = true;
        if (seen.has(key)) continue;
        seen.add(key);
        const child = visit(state, parent.depth + 1, { parent, frame: inputs });
        const result = inspect(child);
        if (result) return result;
        next.push(child);
      }
      if (!changed) stuck.push({ depth: parent.depth, areas: parent.areas });
    }
    layer = next;
  }
  return report({ status: "exhausted" });
}
