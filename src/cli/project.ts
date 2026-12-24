import { registerHooks } from "node:module";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { buildProject, listenLocal, privateHost, startWatchHost } from "../dev.ts";
import type { Project } from "../project.ts";
import { AssetListError, readAssetList } from "../server/assets.ts";
import type { Trace } from "../testing/trace.ts";
import { type Command, type CommandResult, exitSoon } from "./cli.ts";
import {
  describeReplay,
  gameFailure,
  ImportStalled,
  matchCommands,
  matchFailure,
  readTrace,
  writeTrace,
} from "./commands.ts";

let importKey = 0;
let hooked = false;

// Node caches each module URL for the life of the process. A new query on each project
// file gives a reload fresh rules. Dependencies, including the SDK, keep their instances.
function freshImports() {
  if (hooked) return;
  hooked = true;
  const root = pathToFileURL(resolve(".") + sep).href;
  registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (!importKey || !result.url.startsWith(root)) return result;
      const url = new URL(result.url);
      if (url.pathname.split("/").includes("node_modules")) return result;
      url.searchParams.set("simwren-import", String(importKey));
      return { ...result, url: url.href };
    },
  });
}

/** Node exits without a result if only an unsettled import remains. Report that import first. */
async function untilStalled<T>(loading: Promise<T>) {
  let stalled = () => {};
  const stall = new Promise<never>((_, reject) => {
    // The immediate keeps the process alive while the command reports the failure.
    stalled = () => void setImmediate(() => reject(new ImportStalled()));
  });
  process.once("beforeExit", stalled);
  return Promise.race([loading, stall]).finally(() => process.off("beforeExit", stalled));
}

/**
 * Only commands that execute trusted game logic may import the project.
 * A dev reload passes a new key and sets a time limit. Earlier modules stay in memory until exit.
 */
export async function loadProject(key?: number): Promise<Project> {
  if (key !== undefined) {
    freshImports();
    importKey = key;
  }
  const url = pathToFileURL(resolve("simwren.ts"));
  const loading: Promise<{ default: Project }> = import(url.href);
  const { default: project } = await (key === undefined ? untilStalled(loading) : loading);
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

/** Report an invalid asset list with the field at fault. Other errors return undefined. */
export function assetFailure(error: unknown) {
  if (!(error instanceof AssetListError)) return undefined;
  const { code, reason, nextStep, path } = error;
  return { ok: false as const, code, reason, nextStep, ...(path ? { path } : {}) };
}

export function projectCommands() {
  const matches = matchCommands({
    async playtest() {
      return (await loadProject()).playtest();
    },
    async replay(trace) {
      return replayProject(await loadProject(), trace);
    },
  });
  return [...matches, retest, fuzz, dev, roomsCommand(), check];
}

const retest: Command = {
  name: "retest",
  help: "retest FILE [--invariant] [--require-done] [--json]\n    Check assertions from tick zero. --invariant skips the project check, for a trace from fuzz. --require-done also requires completion within the recorded inputs.",
  argument: "a trace file",
  flags: ["invariant", "require-done"],
  async run({ argument, options }) {
    const data = readTrace(argument);
    if (!data.ok) return data;
    try {
      const project = await loadProject();
      if (project.gameId !== data.trace.gameId)
        return {
          ok: false,
          code: "unknown-game",
          reason: "The trace belongs to another game.",
          nextStep: "Run retest in the original game directory.",
        };
      const requireDone = options.has("require-done");
      const invariantOnly = options.has("invariant");
      const result = invariantOnly
        ? project.retestInvariant?.(data.trace, { requireDone })
        : project[requireDone ? "retestCompletion" : "retest"]?.(data.trace);
      if (!result)
        return {
          ok: false,
          code: "config",
          reason: `This project does not support retest${invariantOnly ? " --invariant" : requireDone ? " --require-done" : ""}.`,
          nextStep: "Update the project SDK.",
        };
      if (result.ok) return result;
      return {
        ...result,
        nextStep:
          result.code === "config"
            ? invariantOnly
              ? data.trace.restored
                ? "Use a fresh playtest or fuzz trace."
                : "Add an invariant callback to the project settings or run retest without --invariant."
              : requireDone
                ? "Use a fresh playtest trace."
                : "Use a fresh playtest trace and define a project check callback."
            : `Inspect the original trace with inspect FILE --tick ${result.tick}.`,
      };
    } catch (error) {
      return gameFailure(error, true);
    }
  },
};

const fuzz: Command = {
  name: "fuzz",
  help: "fuzz [--runs N] [--seed N] [--record-failure FILE] [--json]\n    Play disturbed bot matches with missed, repeated and altered commands. Shorten the first failure. Defaults to 100 runs with seed 1.",
  options: ["runs", "seed", "record-failure"],
  async run({ options }) {
    const numbers = { runs: 100, seed: 1 };
    for (const [name, low, high] of [
      ["runs", 1, 100_000],
      ["seed", 0, 0xffffffff],
    ] as const) {
      const value = options.get(name);
      if (value === undefined) continue;
      const number = Number(value);
      if (!/^\d+$/.test(value) || number < low || number > high)
        return {
          ok: false,
          code: "usage",
          reason: `Invalid --${name}.`,
          nextStep: `Choose a whole number from ${low} to ${high}.`,
        };
      numbers[name] = number;
    }
    try {
      const project = await loadProject();
      const result = project.fuzz?.(numbers);
      if (!result)
        return {
          ok: false,
          code: "config",
          reason: "This project does not support fuzz.",
          nextStep: "Update the project SDK.",
        };
      if (result.ok) return result;
      const { trace, source: _source, reason, ...details } = result;
      const again = `run fuzz with --seed ${result.seed} --runs ${result.run} or more.`;
      const failed = {
        ...details,
        reason: `Tick ${result.tick}: ${reason}.`,
        nextStep: `Fix the rules, then ${again}`,
      };
      const file = options.get("record-failure");
      if (!file) return failed;
      // Without a valid initial state there is nothing to record.
      if (!trace) return { ...failed, traceRecorded: false };
      const error = writeTrace(file, trace, "--record-failure");
      return error
        ? {
            ...failed,
            traceRecorded: false,
            traceError: error,
            nextStep: `${error.reason} ${error.nextStep}`,
          }
        : {
            ...failed,
            traceRecorded: true,
            ...(result.code === "assertion"
              ? { nextStep: `Fix the rules, then run retest FILE --invariant and ${again}` }
              : {}),
          };
    } catch (error) {
      return gameFailure(error, true);
    }
  },
};

function replayProject(project: Project, trace: Trace) {
  if (trace.gameId !== project.gameId) {
    return {
      ok: false as const,
      code: "unknown-game",
      reason: "The trace belongs to another game.",
      nextStep: "Run replay in the original game directory.",
    };
  }
  return project.replay(trace);
}

/** Build first so compiler failures cannot run even the project's top-level code. */
export async function compileProject() {
  const build = await buildProject();
  if (!build.ok) {
    const { diagnostics, inputs: _inputs, ...failure } = build;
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
      readAssetList();
      const { result, summary } = build.project.playtest();
      if (!result.ok) return matchFailure(result);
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
      return assetFailure(error) ?? gameFailure(error, true);
    }
  },
};

type Examples = Record<string, () => Promise<ReturnType<typeof privateHost>>>;

export function roomsCommand(examples?: Examples): Command {
  return {
    name: "rooms",
    help: examples
      ? `rooms [--game ${Object.keys(examples).join("|")}] [--port N] [--json]\n    Serve local invite-only matches. Build first. Defaults to ${Object.keys(examples)[0]} on port 3177.`
      : "rooms [--port N] [--json]\n    Build and serve local invite-only matches. Use 0 for a free port (default 3177).",
    options: examples ? ["port", "game"] : ["port"],
    run({ options }) {
      return serve(options, examples ?? "private");
    },
  };
}

const dev: Command = {
  name: "dev",
  help: "dev [--port N] [--no-watch] [--no-overlay] [--json]\n    Build and serve a trusted project locally. Rebuild and reload after each saved edit. Use 0 for a free port (default 3177).",
  options: ["port"],
  flags: ["no-watch", "no-overlay"],
  run({ options }) {
    return serve(options, "dev");
  },
};

async function serve(
  options: ReadonlyMap<string, string>,
  mode: Examples | "private" | "dev",
): Promise<CommandResult> {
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
  try {
    let host: Awaited<ReturnType<typeof listenLocal>>;
    if (typeof mode === "object") {
      const names = Object.keys(mode);
      const game = options.get("game") ?? names[0];
      const create = game && Object.hasOwn(mode, game) && mode[game];
      if (!create)
        return {
          ok: false,
          code: "usage",
          reason: "Unknown game.",
          nextStep: "Choose " + names.join(" or ") + ".",
        };
      host = await listenLocal(await create(), port);
    } else {
      const compiled = await compileProject();
      if (!compiled.ok) return compiled;
      const build = await importProject();
      if (!build.ok) return build;
      if (mode === "private" && typeof build.project.createRoomHost !== "function") {
        return {
          ok: false as const,
          code: "project",
          reason: "The project does not support private rooms.",
          nextStep: "Use defineProject from the current SDK or provide createRoomHost in simwren.ts.",
        };
      }
      host =
        mode === "private"
          ? await listenLocal(privateHost(build.project), port)
          : await startWatchHost(build.project, port, {
              load: loadProject,
              inputs: compiled.inputs,
              emitted: compiled.emitted,
              watch: !options.has("no-watch"),
              overlay: !options.has("no-overlay"),
              async replay(project, trace) {
                try {
                  return describeReplay(await replayProject(project, trace));
                } catch (error) {
                  return gameFailure(error, true);
                }
              },
              describe: error => assetFailure(error) ?? gameFailure(error, true),
              report(event) {
                if (event.ok) return console.error(`Reloaded build ${event.generation}.`);
                if ("diagnostics" in event && event.diagnostics) console.error(event.diagnostics);
                console.error(`${event.reason} ${event.nextStep}`);
              },
            });
    }
    const stop = async () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      try {
        await host.close();
      } catch (error) {
        console.error("The host did not stop cleanly. Check this error and any saved progress.", error);
        process.exitCode = 1;
      }
      // Wait for the host first, because its final saves can outlast the grace period.
      exitSoon();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return { ok: true, ready: true, port: host.port, ...(mode === "dev" ? {} : { rooms: "private" }) };
  } catch (error) {
    const assets = assetFailure(error);
    if (assets) return assets;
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
}
