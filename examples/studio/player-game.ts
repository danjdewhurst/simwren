import type { PrivateGame } from "../../src/game.ts";
import type { Project } from "../../src/project3d.ts";
import { projectGame, type Command, type State } from "./game.ts";
import {
  type Choice,
  type Personal,
  type PlayerState,
  choose,
  variables,
  visible,
  startPage,
} from "./panels.ts";

type Session = { world: State; match: number; round: number; seats: Personal[] };
export type PlayerCommand = Command | Choice;
export function playerGame(
  project: Project,
  solo = false,
  fired?: (index: number) => void,
): PrivateGame<Session, PlayerCommand, PlayerState> & {
  resetSeat: (state: Session, slot: number) => Session;
} {
  const game = projectGame(project, solo, fired);
  const panels = new Map(project.levels.map(l => [l.id, structuredClone(l.panels)]));
  const start = project.start;
  function scene(world: State) {
    return world.checkpoint?.level ?? start;
  }
  function fresh(world: State, match = 0, round = 0) {
    return { world, match, round, seats: Array.from({ length: game.slots }, startPage) };
  }
  function action({ world, seats, match, round }: Session, slot: number, input: Choice) {
    const personal = seats[slot];
    if (
      world.won ||
      world.custom?.lost ||
      input.visit !== match + "." + round ||
      !personal ||
      scene(world) !== input.scene
    )
      return;
    const panel = panels.get(input.scene)?.[input.panel];
    if (panel && visible(panel, variables(world, personal))) return panel.buttons[input.button];
  }
  return {
    slots: game.slots,
    tickMs: game.tickMs,
    initial: () => fresh(game.initial()),
    resetSeat({ world, seats, match, round }, slot) {
      return { world, match, round, seats: seats.map((p, i) => (i === slot ? startPage() : { ...p })) };
    },
    view({ world, seats, match, round }, slot) {
      const personal = seats[slot];
      return personal && panels.get(scene(world))
        ? { ...world, visit: match + "." + round, personal: { ...personal } }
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
      return !!panels.get(value.scene)?.[value.panel]?.buttons[value.button];
    },
    legal(state, slot, input) {
      return game.accepts(input) || !!action(state, slot, input);
    },
    step(state, inputs) {
      const world = game.step(
        state.world,
        inputs.map(i => (game.accepts(i) ? i : null)),
      );
      if (scene(world) !== scene(state.world) || inputs.some(i => typeof i === "string" && game.accepts(i)))
        return fresh(world, state.match, state.round + 1);
      const seats = state.seats.map((p, slot) => {
        const input = inputs[slot];
        const button =
          input && typeof input === "object" && "scene" in input && this.accepts(input)
            ? action(state, slot, input)
            : undefined;
        return button ? choose(p, button) : { ...p };
      });
      return { ...state, world, seats };
    },
  };
}

// Assign a new match number outside the deterministic rules on each host reset.
// A socket cannot outlive its host, so this counter only needs host-local scope.
export function hostedPlayerGame(project: Project) {
  const game = playerGame(project);
  let match = 0;
  return { ...game, initial: () => ({ ...game.initial(), match: ++match }) };
}
