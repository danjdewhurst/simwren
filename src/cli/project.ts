import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Project } from "../project.ts";
import { matchCommands } from "./commands.ts";

/** Only commands that execute trusted game logic may import the project. */
export async function loadProject(): Promise<Project> {
  const url = pathToFileURL(resolve("simwren.ts"));
  const { default: project } = await import(url.href);
  if (
    !project ||
    typeof project.gameId !== "string" ||
    !project.gameId.trim() ||
    typeof project.playtest !== "function" ||
    typeof project.replay !== "function" ||
    typeof project.createHost !== "function"
  ) {
    throw new TypeError("Export a project from simwren.ts.");
  }
  return project;
}

export function projectCommands() {
  return matchCommands({
    async playtest() {
      return (await loadProject()).playtest();
    },
    async replay(trace) {
      const project = await loadProject();
      if (trace.gameId !== project.gameId) {
        return {
          ok: false,
          code: "unknown-game",
          reason: "The trace belongs to another game.",
          nextStep: "Run replay in the original game directory.",
        };
      }
      return project.replay(trace);
    },
  });
}
