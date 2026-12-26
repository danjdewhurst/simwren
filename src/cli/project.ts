import { registerHooks } from "node:module";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { listenLocal, privateHost } from "../dev.ts";
import { buildProject, describeBuildFailure } from "../devtools/build.ts";
import type { ClientImports } from "../devtools/imports.ts";
import { type Lag, maxLagMs } from "../devtools/lag.ts";
import { errorDetail } from "../devtools/reload.ts";
import type { Project } from "../project.ts";
import { AssetListError, readAssetList } from "../server/assets.ts";
import { type ThrownMatch, watchPlaytest } from "../testing/runner.ts";
import type { Trace } from "../testing/trace.ts";
import { type Command, type CommandResult, escapeControls, exitSoon, isGuarded } from "./cli.ts";
import { chooseAddress, printQr } from "./network.ts";
import {
  describeReplay,
  gameFailure,
  ImportStalled,
  matchCommands,
  matchFailure,
  printDetail,
  projectFailure,
  readTrace,
  replayChanged,
  thrownFailure,
  writeTrace,
} from "./commands.ts";

/** Only a host needs these modules. They load the HTTP and WebSocket libraries, so other commands start without them. */
async function hostModules() {
  const [dev, { SeatBotsError }, { RoomSettingsError }] = await Promise.all([
    import("../dev.ts"),
    import("../server.ts"),
    import("../server/rooms.ts"),
  ]);
  return { ...dev, SeatBotsError, RoomSettingsError };
}
type HostModules = Awaited<ReturnType<typeof hostModules>>;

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

const seedRange = [0, 0xffffffff] as const;

/** Read a decimal option, or return the default if it is absent. */
function wholeNumber<Default>(
  name: string,
  value: string | undefined,
  [low, high]: readonly [number, number],
  fallback: Default,
) {
  if (value === undefined) return { ok: true as const, value: fallback };
  const number = Number(value);
  if (/^\d+$/.test(value) && number >= low && number <= high) return { ok: true as const, value: number };
  return {
    ok: false as const,
    code: "usage",
    reason: `Invalid --${name}.`,
    nextStep: `Choose a whole number from ${low} to ${high}.`,
  };
}

const unseeded = {
  ok: false as const,
  code: "config",
  reason: "This project has no seeded matches.",
  nextStep: "Add a start(seed) callback to the project settings.",
};

/** Load the project and start its matches from the recorded seed or an explicit --seed. */
async function loadSeeded(value: string | undefined, trace?: Trace, current?: Project) {
  const recorded = trace?.projectSeed;
  const seed = wholeNumber("seed", value, seedRange, recorded);
  if (!seed.ok) return seed;
  if (recorded !== undefined && seed.value !== recorded)
    return {
      ok: false as const,
      code: "usage",
      reason: `--seed conflicts with the recorded seed ${recorded}.`,
      nextStep: "Omit --seed to use the recorded start.",
    };
  const project = current ?? (await loadProject());
  if (trace && project.gameId !== trace.gameId)
    return {
      ok: false as const,
      code: "unknown-game",
      reason: "The trace belongs to another game.",
      nextStep: "Run the command in the original game directory.",
    };
  if (seed.value === undefined) return { ok: true as const, project };
  if (!project.seeded) return unseeded;
  return { ok: true as const, project: project.seeded(seed.value), seed: seed.value };
}

/** Older traces may require an explicit seed. */
function seedHint(command: string, seed?: string, recorded?: number) {
  if (recorded !== undefined) return `Check how start(${recorded}) changed since recording.`;
  return seed === undefined
    ? `If the match had a seed, run ${command} FILE --seed N with that seed.`
    : `Check that --seed ${seed} is the seed of the recorded match.`;
}

/** Report bots that cannot fill the seats and settings that no room can run. Other errors use the asset report. */
function hostFailure(error: unknown, { RoomSettingsError, SeatBotsError }: HostModules) {
  if (error instanceof RoomSettingsError)
    return {
      ok: false as const,
      code: "config",
      reason: `Private rooms cannot host this game. ${error.message}`,
      nextStep: "Change the setting in the game.",
    };
  if (!(error instanceof SeatBotsError)) return assetFailure(error);
  return { ok: false as const, code: error.code, reason: error.message, nextStep: error.nextStep };
}

export function projectCommands() {
  const matches = matchCommands({
    async playtest(value, onThrow) {
      const loaded = await loadSeeded(value);
      if (!loaded.ok) return loaded;
      const { seed, project } = loaded;
      if (seed === undefined) return watchPlaytest(project, onThrow);
      const match = watchPlaytest(project, thrown => {
        onThrow?.({ tick: thrown.tick, trace: () => ({ ...thrown.trace(), projectSeed: seed }) });
      });
      return { ...match, trace: { ...match.trace, projectSeed: seed }, summary: { ...match.summary, seed } };
    },
    replay: replayProject,
  });
  const commands = [...matches, retest, sweep, fuzz, dev, roomsCommand(), check];
  return commands.map(command => ({ ...command, failure: projectFailure }));
}

const retest: Command = {
  name: "retest",
  help: "retest FILE [--seed N] [--invariant] [--require-done] [--json]\n    Check assertions from tick zero. Use the recorded seed automatically. Supply --seed for older seeded traces. --invariant skips the project check, for a trace from fuzz. --require-done also requires completion within the recorded inputs.",
  argument: "a trace file",
  options: ["seed"],
  flags: ["invariant", "require-done"],
  async run({ argument, options }) {
    const data = readTrace(argument);
    if (!data.ok) return data;
    try {
      const value = options.get("seed");
      const loaded = await loadSeeded(value, data.trace);
      if (!loaded.ok) return loaded;
      const { project } = loaded;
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
      // New rules can change the start on purpose, so another start alone does not fail the retest.
      const moved =
        project.seeded &&
        (result.ok || result.code !== "config") &&
        !project.replay({ ...data.trace, steps: [] }).ok &&
        `The recorded match started from another state. ${seedHint("retest", value, data.trace.projectSeed)}`;
      if (result.ok) return moved ? { ...result, note: moved } : result;
      return {
        ...result,
        nextStep:
          (moved ? `${moved} ` : "") +
          (result.code === "config"
            ? invariantOnly
              ? data.trace.restored
                ? "Use a fresh playtest or fuzz trace."
                : "Add an invariant callback to the project settings or run retest without --invariant."
              : requireDone
                ? "Use a fresh playtest trace."
                : "Use a fresh playtest trace and define a project check callback."
            : `Inspect the original trace with inspect FILE --tick ${result.tick}.${
                result.code === "input" && result.slot !== null
                  ? " If the new rules refuse this command on purpose, retest cannot go further. Check the fix with a fresh playtest, or repeat fuzz with the same --seed and --runs."
                  : ""
              }`),
      };
    } catch (error) {
      return projectFailure(error);
    }
  },
};

const sweep: Command = {
  name: "sweep",
  help: "sweep [--runs N] [--seed N] [--json]\n    Play the bots on consecutive seeds and summarize the results. Defaults to 100 runs from seed 1. Needs a start(seed) setting.",
  options: ["runs", "seed"],
  async run({ options }) {
    const runs = wholeNumber("runs", options.get("runs"), [1, 10_000], 100);
    if (!runs.ok) return runs;
    const seed = wholeNumber("seed", options.get("seed"), seedRange, 1);
    if (!seed.ok) return seed;
    if (seed.value + runs.value - 1 > seedRange[1])
      return {
        ok: false,
        code: "usage",
        reason: `The last seed exceeds ${seedRange[1]}.`,
        nextStep: "Choose a lower --seed or fewer --runs.",
      };
    try {
      const report = (await loadProject()).sweep?.({ runs: runs.value, seed: seed.value });
      if (!report) return unseeded;
      const [first] = report.failures;
      if (!first) return { ...report, ok: true };
      const place = first.tick === null ? "" : `, tick ${first.tick}`;
      return {
        ...report,
        ok: false,
        code: first.code,
        reason: `${report.runs - report.passed} of ${report.runs} matches failed. Seed ${first.seed}${place}: ${first.reason}.`,
        nextStep: `Run playtest --seed ${first.seed} --record-failure FILE.`,
      };
    } catch (error) {
      return projectFailure(error);
    }
  },
};

const fuzz: Command = {
  name: "fuzz",
  help: "fuzz [--runs N] [--seed N] [--record-failure FILE] [--json]\n    Play disturbed bot matches with missed, repeated and altered commands. Shorten the first failure. Defaults to 100 runs with seed 1.",
  options: ["runs", "seed", "record-failure"],
  async run({ options }) {
    const runs = wholeNumber("runs", options.get("runs"), [1, 100_000], 100);
    if (!runs.ok) return runs;
    const seed = wholeNumber("seed", options.get("seed"), seedRange, 1);
    if (!seed.ok) return seed;
    try {
      const project = await loadProject();
      const result = project.fuzz?.({ runs: runs.value, seed: seed.value });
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
            ...(result.source === "invariant" && result.code === "assertion"
              ? { nextStep: `Fix the rules, then run retest FILE --invariant and ${again}` }
              : {}),
          };
    } catch (error) {
      return projectFailure(error);
    }
  },
};

async function replayProject(trace: Trace, seed?: string, current?: Project) {
  const loaded = await loadSeeded(seed, trace, current);
  if (!loaded.ok) return loaded;
  const { project } = loaded;
  const result = project.replay(trace);
  if (!project.seeded || result.ok || result.code !== "initial") return result;
  return {
    ...result,
    reason: `Replay differs at tick 0, ${result.path}.`,
    nextStep: `${seedHint("replay", seed, trace.projectSeed)} Otherwise, run inspect on the same trace with --tick 0.`,
  };
}

/** Build first so compiler failures cannot run even the project's top-level code. */
export async function compileProject() {
  const build = await buildProject();
  if (!build.ok) {
    const { failure, messages } = describeBuildFailure(build);
    if (messages) printDetail(messages);
    return failure;
  }
  const { readClientImports } = await import("../dev.ts");
  const client = await readClientImports(build.emitted);
  reportClient(client);
  return { ...build, client: client.modules };
}

/** A custom host can serve more files, so an import that the default page cannot load is only a warning. */
function reportClient({ modules, warnings }: ClientImports) {
  for (const warning of warnings) console.error(escapeControls(`Warning: ${warning}`));
  // An accidental import can publish private rules, so name each file on every build.
  if (modules.size)
    console.error(
      escapeControls(
        `The page loads these game modules, so every player can read them: ${[...modules.keys()].sort().join(", ")}.`,
      ),
    );
}

export async function importProject() {
  try {
    return { ok: true as const, project: await loadProject() };
  } catch (error) {
    return projectFailure(error);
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
    let thrown: ThrownMatch | undefined;
    try {
      readAssetList();
      const { result, summary } = watchPlaytest(build.project, match => {
        thrown = match;
      });
      if (!result.ok) return matchFailure(result);
      if (!summary.repeatable) {
        return replayChanged(summary.divergence);
      }
      return { ...summary, ok: true };
    } catch (error) {
      return assetFailure(error) ?? thrownFailure(error, thrown, true);
    }
  },
};

type Examples = Record<string, () => Promise<ReturnType<typeof privateHost>>>;

const addressHelp =
  "--address serves other devices on one IPv4 address of this computer. lan selects its only private address.";

export function roomsCommand(examples?: Examples): Command {
  return {
    name: "rooms",
    help: examples
      ? `rooms [--game ${Object.keys(examples).join("|")}] [--port N] [--address IP|lan] [--json]\n    Serve local invite-only matches. Build first. Defaults to ${Object.keys(examples)[0]} on port 3177. ${addressHelp}`
      : `rooms [--port N] [--address IP|lan] [--json]\n    Build and serve local invite-only matches. Use 0 for a free port (default 3177). ${addressHelp}`,
    options: ["port", "address", ...(examples ? ["game"] : [])],
    run({ options }) {
      return serve(options, examples ?? "private");
    },
  };
}

/** Read --lag and --jitter, or nothing if both are absent. */
function readLag(options: ReadonlyMap<string, string>) {
  const lag = wholeNumber("lag", options.get("lag"), [0, maxLagMs], 0);
  if (!lag.ok) return lag;
  const jitter = wholeNumber("jitter", options.get("jitter"), [0, maxLagMs], 0);
  if (!jitter.ok) return jitter;
  if (jitter.value > lag.value)
    return {
      ok: false as const,
      code: "usage",
      reason: "--jitter is longer than --lag.",
      nextStep: "Choose a --jitter from 0 to the value of --lag.",
    };
  const given = options.has("lag") || options.has("jitter");
  return { ok: true as const, value: given ? { lag: lag.value, jitter: jitter.value } : undefined };
}

const dev: Command = {
  name: "dev",
  help: "dev [--port N] [--bots] [--lag MS] [--jitter MS] [--keep-match] [--no-watch] [--no-overlay] [--json]\n    Build and serve a trusted project locally. Rebuild and reload after each saved edit. --bots plays each seat without a browser with the project's bots. --lag delays each player message by 0 to 2000 ms in each direction, and --jitter varies that delay. --keep-match continues the match after a reload. Use 0 for a free port (default 3177).",
  options: ["port", "lag", "jitter"],
  flags: ["bots", "keep-match", "no-watch", "no-overlay"],
  async run({ options }) {
    if (options.has("keep-match") && options.has("no-overlay"))
      return {
        ok: false,
        code: "usage",
        reason: "--keep-match does not work with --no-overlay.",
        nextStep: "Remove --no-overlay. Its scripts name each tab, so the match can find its players again.",
      };
    const delay = readLag(options);
    return delay.ok ? serve(options, "dev", delay.value) : delay;
  },
};

async function serve(
  options: ReadonlyMap<string, string>,
  mode: Examples | "private" | "dev",
  lag?: Lag,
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
  let address: string | undefined;
  let stopping = false;
  const modules = await hostModules();
  const { listenLocal, privateHost, startWatchHost } = modules;
  try {
    const selected = options.get("address");
    if (selected !== undefined) {
      const chosen = chooseAddress(selected);
      if (!chosen.ok) return chosen;
      address = chosen.address;
    }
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
      host = await listenLocal(await create(), port, address);
    } else {
      const startedAt = Date.now();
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
      if (mode === "private")
        host = await listenLocal(privateHost(build.project, compiled.client), port, address);
      else {
        const watch = await startWatchHost(build.project, port, {
          load: loadProject,
          inputs: compiled.inputs,
          startedAt,
          emitted: compiled.emitted,
          client: compiled.client,
          bots: options.has("bots"),
          lag,
          keepMatch: options.has("keep-match"),
          matchChanged(text, diagnostics) {
            if (diagnostics) printDetail(diagnostics);
            console.error(escapeControls(text));
          },
          watch: !options.has("no-watch"),
          overlay: !options.has("no-overlay"),
          async replay(project, trace) {
            try {
              return describeReplay(await replayProject(trace, undefined, project));
            } catch (error) {
              return projectFailure(error);
            }
          },
          describe: error => hostFailure(error, modules) ?? gameFailure(error, true),
          report(event) {
            if (event.ok) {
              console.error(`Reloaded build ${event.generation}.`);
              return reportClient(event.client);
            }
            // An error of project code that is due at the start fails the command, which reports it. Other failures,
            // such as a watcher that cannot start, reach nobody else.
            if (event.code === "project" && isGuarded()) return;
            // Project code can still fail after a stop, for example in its final save. A script must see that.
            if (event.code === "project" && stopping) process.exitCode = 1;
            if ("diagnostics" in event && event.diagnostics) printDetail(event.diagnostics);
            console.error(escapeControls(`${event.reason} ${event.nextStep}`));
          },
        });
        host = watch;
        if (!options.has("no-overlay") && (watch.status().slots ?? 0) > 1)
          console.error(`Every seat on one page: http://127.0.0.1:${host.port}/simwren-dev/seats`);
      }
    }
    const stop = async () => {
      stopping = true;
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
    const url = `http://${address ?? "127.0.0.1"}:${host.port}/`;
    if (address !== undefined) {
      if (process.stderr.isTTY) printQr(url);
      console.error(`Open ${url} on each device.`);
      console.error(
        "Warning: Anyone who can reach this address can open the game and create a room. The traffic is not encrypted.",
      );
    }
    return {
      ok: true,
      ready: true,
      port: host.port,
      ...(mode === "dev" ? lag : { rooms: "private" }),
      url,
    };
  } catch (error) {
    const failed = hostFailure(error, modules);
    if (failed) return failed;
    if (error instanceof Error && "syscall" in error && error.syscall === "listen") {
      return {
        ok: false,
        code: "listen",
        reason: `Cannot listen on ${address === undefined ? "" : `${address}, `}port ${port}.`,
        nextStep: "Choose another port or use --port 0.",
      };
    }
    // The checkout serves its own examples, not a project.
    if (typeof mode !== "object") printDetail(errorDetail(error));
    return {
      ok: false,
      code: "host",
      reason: "Cannot start the local game.",
      nextStep: "Check game initialization, browser assets and local network access.",
    };
  }
}
