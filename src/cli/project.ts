import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildProject, startDevHost } from "../dev.ts";
import type { Project } from "../project.ts";
import type { Command } from "./cli.ts";
import { gameFailure, matchCommands } from "./commands.ts";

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
  const matches = matchCommands({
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
  return [...matches, dev, check];
}

/** Build first so compiler failures cannot run even the project's top-level code. */
export async function compileProject() {
  const build = await buildProject();
  if (!build.ok) {
    const { diagnostics, ...failure } = build;
    if (diagnostics) console.error(diagnostics);
    return failure;
  }
  return build;
}

export async function importProject() {
  try {
    return { ok: true as const, project: await loadProject() };
  } catch (error) {
    return gameFailure(error, true);
  }
}

async function prepareProject() {
  const build = await compileProject();
  return build.ok ? importProject() : build;
}

const check: Command = {
  name: "check",
  help: "check [--json]\n    Compile the trusted project in strict mode, run its bots and replay every tick.",
  async run() {
    const build = await prepareProject();
    if (!build.ok) return build;
    try {
      const { result, summary } = build.project.playtest();
      if (!result.ok) {
        return {
          ok: false,
          code: result.code,
          tick: result.tick,
          reason: `Tick ${result.tick}: ${result.reason}.`,
          nextStep: "Check the bots and game rules.",
        };
      }
      if (!summary.repeatable) {
        return {
          ok: false,
          code: "repeatability",
          reason: "The game state changed on replay.",
          nextStep: "Check the initial state and rules for nondeterminism.",
        };
      }
      return { ...summary, ok: true };
    } catch (error) {
      return gameFailure(error, true);
    }
  },
};

const dev: Command = {
  name: "dev",
  help: "dev [--port N] [--json]\n    Build and serve a trusted project locally. Use 0 for a free port (default 3177). Restart after edits.",
  options: ["port"],
  async run({ options }) {
    const value = options.get("port") ?? "3177";
    const port = Number(value);
    if (!/^\d+$/.test(value) || port > 65535) {
      return {
        ok: false,
        code: "usage",
        reason: "Invalid --port.",
        nextStep: "Choose a decimal port from 0 to 65535.",
      };
    }
    const build = await prepareProject();
    if (!build.ok) return build;
    try {
      const host = await startDevHost(build.project, port);
      const stop = () => {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        void host.close();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return { ok: true, ready: true, port: host.port };
    } catch (error) {
      if (error instanceof Error && "syscall" in error && error.syscall === "listen") {
        return {
          ok: false,
          code: "listen",
          reason: `Cannot listen on port ${port}.`,
          nextStep: "Choose another port or use --port 0.",
        };
      }
      return {
        ok: false,
        code: "host",
        reason: "Cannot start the local game.",
        nextStep: "Check game initialization, browser assets and local network access.",
      };
    }
  },
};
