import { tickTimer, type Timing } from "./profile.ts";
import type { PrivateGame } from "../../src/game.ts";
import type { Project } from "../../src/project3d.ts";
import { finished, projectGame, type Command, type State } from "./game.ts";
import {
  type Choice,
  questPanel,
  type Personal,
  type PlayerState,
  choose,
  variables,
  visible,
  startPage,
} from "./panels.ts";

// A path records each grant once. Anonymous replacement seats cannot read a retired path.
type Progress = { scene: string; owner: number; path: string[]; rewards: string[]; retired?: true };
type Session = { journal?: Progress[]; world: State; match: number; round: number; seats: Personal[] };
export type PlayerCommand = Command | Choice;
export function playerGame(
  project: Project,
  solo = false,
  fired?: (index: number) => void,
  physicsBoundary?: (active: boolean) => void,
): PrivateGame<Session, PlayerCommand, PlayerState> & {
  acceptsJournal: (value: unknown) => value is Progress[];
  resetSeat: (state: Session, slot: number) => Session;
} {
  const game = projectGame(project, solo, fired, physicsBoundary);
  const panels = new Map(project.levels.map(l => [l.id, structuredClone(l.panels)]));
  const quests = new Map(project.levels.filter(l => l.quest).map(l => [l.id, structuredClone(l.quest)]));
  const start = project.start;
  const first = project.levels.find(l => l.id === start);
  // Nobody can reset a running match of a plain level, only a finished one.
  const plain = !first?.exits?.length && !first?.environment && !first?.quest;
  function story(state: Session, slot: number) {
    const id = scene(state.world);
    const quest = quests.get(id);
    if (!quest || !state.seats[slot]) return;
    const owner = quest.scope === "shared" ? -1 : slot;
    const progress = state.journal?.find(p => p.scene === id && p.owner === owner) ?? {
      scene: id,
      owner,
      path: [],
      rewards: [],
    };
    if (progress.retired) return;
    const current = progress.path.at(-1) ?? "start";
    const objective = quest.branches.find(b => b.id === current)?.objective ?? quest.objective;
    const buttons = quest.branches.flatMap((b, index) => {
      if (b.from !== current) return [];
      const locked = !!b.when && !state.world.custom?.variables[b.when];
      return [{ index, locked, label: b.choice + (locked ? " · Needs " + b.when : "") }];
    });
    const text = objective + (progress.rewards.length ? " · Rewards: " + progress.rewards.join(", ") : "");
    return { progress, quest, card: { text, buttons } };
  }
  function scene(world: State) {
    return world.checkpoint?.level ?? start;
  }
  function fresh(world: State, match = 0, round = 0) {
    return {
      ...(quests.size ? { journal: [] as Progress[] } : {}),
      world,
      match,
      round,
      seats: Array.from({ length: game.slots }, startPage),
    };
  }
  function action(state: Session, slot: number, input: Choice) {
    const { world, seats, match, round } = state;
    const personal = seats[slot];
    if (
      world.won ||
      world.custom?.lost ||
      input.visit !== match + "." + round ||
      !personal ||
      scene(world) !== input.scene
    )
      return;
    if (input.panel === questPanel) {
      const storyNow = story(state, slot);
      if (!storyNow?.card.buttons.some(b => b.index === input.button && !b.locked)) return;
      const branch = storyNow.quest.branches[input.button];
      if (branch) return { progress: storyNow.progress, branch };
      return;
    }
    const panel = panels.get(input.scene)?.[input.panel];
    if (panel && visible(panel, variables(world, personal))) return panel.buttons[input.button];
  }
  return {
    slots: game.slots,
    tickMs: game.tickMs,
    initial: () => fresh(game.initial()),
    // Only the host may save a whole match journal. Never send it in a player view.
    acceptsJournal(value): value is Progress[] {
      if (!Array.isArray(value) || value.length > quests.size * game.slots) return false;
      const seen = new Set<string>();
      for (const entry of value) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
        const { scene, owner, path, rewards, retired } = entry;
        const quest = quests.get(scene);
        if (!quest || !Array.isArray(path) || !path.length || path.length > quest.branches.length)
          return false;
        if (
          quest.scope === "shared"
            ? owner !== -1
            : !Number.isInteger(owner) || owner < 0 || owner >= game.slots
        )
          return false;
        if ("retired" in entry && (retired !== true || owner === -1)) return false;
        if (Object.keys(entry).length !== (retired ? 5 : 4)) return false;
        const key = JSON.stringify([scene, owner]);
        if (seen.has(key)) return false;
        seen.add(key);
        let from = "start";
        const earned = new Set<string>();
        for (const id of path) {
          const branch = quest.branches.find(b => b.id === id && b.from === from);
          if (!branch) return false;
          if (branch.reward) earned.add(branch.reward);
          from = id;
        }
        if (JSON.stringify([...earned]) !== JSON.stringify(rewards)) return false;
      }
      return true;
    },
    resetSeat(state, slot) {
      const { world, seats, match, round, journal } = state;
      return {
        ...(journal
          ? { journal: journal.map(p => (p.owner === slot ? { ...p, retired: true as const } : p)) }
          : {}),
        world,
        match,
        round,
        seats: seats.map((p, i) => (i === slot ? startPage() : { ...p })),
      };
    },
    view(state, slot) {
      const { world, seats, match, round } = state;
      const quest = story(state, slot)?.card;
      const personal = seats[slot];
      return personal && (quest || panels.get(scene(world)))
        ? { ...world, ...(quest ? { quest } : {}), visit: match + "." + round, personal: { ...personal } }
        : world;
    },
    accepts(value): value is PlayerCommand {
      if (game.accepts(value)) return true;
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        Object.keys(value).length !== 4 ||
        !("visit" in value) ||
        typeof value.visit !== "string" ||
        !("scene" in value) ||
        typeof value.scene !== "string" ||
        !("panel" in value) ||
        typeof value.panel !== "number" ||
        !Number.isInteger(value.panel) ||
        !("button" in value) ||
        typeof value.button !== "number" ||
        !Number.isInteger(value.button)
      )
        return false;
      if (value.panel === questPanel) return !!quests.get(value.scene)?.branches[value.button];
      return !!panels.get(value.scene)?.[value.panel]?.buttons[value.button];
    },
    legal(state, slot, input) {
      if (input === "again" || (plain && typeof input === "string")) return finished(state.world);
      return game.accepts(input) || !!action(state, slot, input);
    },
    step(state, inputs) {
      const world = game.step(
        state.world,
        inputs.map(i => (game.accepts(i) ? i : null)),
      );
      if (
        scene(world) !== scene(state.world) ||
        inputs.some(i => i === "retry" || i === "restart" || (i === "again" && finished(state.world)))
      )
        return {
          ...fresh(world, state.match, state.round + 1),
          ...(state.journal ? { journal: structuredClone(state.journal) } : {}),
        };
      const journal = state.journal && structuredClone(state.journal);
      const seats = state.seats.map((p, slot) => {
        const input = inputs[slot];
        const button =
          input && typeof input === "object" && "scene" in input && this.accepts(input)
            ? action(state, slot, input)
            : undefined;
        if (button && "progress" in button) {
          const { progress, branch } = button;
          // Evaluate against the old snapshot. The first slot wins a simultaneous shared choice.
          const saved = journal?.find(p => p.scene === progress.scene && p.owner === progress.owner);
          if (!saved || saved.path.length === progress.path.length) {
            const next = saved ?? structuredClone(progress);
            next.path.push(branch.id);
            if (branch.reward && !next.rewards.includes(branch.reward)) next.rewards.push(branch.reward);
            if (!saved) journal?.push(next);
          }
          return { ...p };
        }
        return button ? choose(p, button) : { ...p };
      });
      return { ...state, world, seats, ...(journal ? { journal } : {}) };
    },
  };
}

// Assign a new match number outside the deterministic rules on each host reset.
// A socket cannot outlive its host, so this counter only needs host-local scope.
export function hostedPlayerGame(project: Project, profile = false) {
  const timer = profile ? tickTimer() : undefined;
  const game = playerGame(project, false, undefined, timer?.physics);
  let match = 0;
  if (timer) {
    const { step, view } = game;
    const times = new WeakMap<Session, Timing>();
    game.step = (state, inputs) => {
      const { result, timing } = timer.measure(() => step.call(game, state, inputs));
      times.set(result, timing);
      return result;
    };
    return {
      ...game,
      initial: () => ({ ...game.initial(), match: ++match }),
      view: (state: Session, slot: number) => ({ ...view.call(game, state, slot), timing: times.get(state) }),
    };
  }

  return { ...game, initial: () => ({ ...game.initial(), match: ++match }) };
}
