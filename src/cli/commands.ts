import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { errorDetail } from "../devtools/reload.ts";
import { type Divergence, divergenceReason, inspectTick, type replayTrace } from "../testing/replay.ts";
import type { ThrownMatch } from "../testing/runner.ts";
import { changedFields, traceTimeline } from "../testing/timeline.ts";
import { type Trace, TraceValidationError, validateTrace } from "../testing/trace.ts";
import { maxTraceBytes, publishTrace } from "../trace-file.ts";
import { type Command, type CommandResult, EarlyExit, escapeControls } from "./cli.ts";

interface Match {
  trace: Trace;
  summary: { ok: boolean; divergence?: Divergence };
  result: { ok: true } | FailedMatch;
}

interface FailedMatch {
  ok: false;
  code: string;
  tick: number;
  reason: string;
  /** Only a mutation names the changed value and field. */
  target?: string;
  path?: string;
  /** Only a refused command names its slot and short text. */
  slot?: number;
  command?: string;
}

type Playtest = Match | ReturnType<typeof failure>;
type Replay = ReturnType<typeof replayTrace> | ReturnType<typeof failure>;

interface MatchOperations {
  /** Omit for a single local project that checks its own trace identity. */
  gameId?: string;
  /** Only games that accept --seed supply its format and default. */
  seedHelp?: string;
  /** Pass onThrow to a project, so an error from its match keeps the tick and the trace. */
  playtest(seed?: string, onThrow?: (match: ThrownMatch) => void): Promise<Playtest>;
  /** Only a local project receives a seed. The other games read it from the trace. */
  replay(trace: Trace, seed?: string): Promise<Replay>;
}

function failure(code: string, reason: string, nextStep: string) {
  return { ok: false as const, code, reason, nextStep };
}

/** Describe a failed bot match for both playtest and check. */
export function matchFailure(result: FailedMatch) {
  const mutation = result.code === "mutation";
  return {
    ...failure(
      result.code,
      `Tick ${result.tick}: ${result.reason}.`,
      mutation ? "Copy the data before you change it." : "Check the bots and game rules.",
    ),
    tick: result.tick,
    ...(mutation ? { target: result.target, path: result.path } : {}),
    ...(result.code === "input" ? { slot: result.slot, command: result.command } : {}),
  };
}

export function readTrace(file: string) {
  let bytes: Buffer;
  try {
    // Do not wait for a writer on a FIFO. Check the same descriptor we read.
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const info = fstatSync(fd);
      if (!info.isFile()) {
        return failure("read", `Not a regular file: ${file}.`, "Choose a regular trace file.");
      }
      if (info.size > maxTraceBytes) {
        return failure("read", "Trace exceeds 16 MiB.", "Use a shorter match trace.");
      }
      bytes = Buffer.alloc(info.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!count) break;
        offset += count;
      }
      if (offset !== info.size) {
        return failure("read", "Trace size changed.", "Wait for the file to finish and retry.");
      }
      bytes = bytes.subarray(0, offset);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return failure(
        "read",
        `Trace file not found: ${file}.`,
        "Check the path or create a trace with playtest --record FILE.",
      );
    }
    return failure(
      "read",
      `Cannot read ${file}.`,
      "Check the path and permissions of the regular trace file.",
    );
  }

  try {
    const trace: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    validateTrace(trace);
    return { ok: true as const, trace };
  } catch (error) {
    if (error instanceof TraceValidationError) {
      return {
        ...failure("trace", `${file}: ${error.message}.`, "Use a valid version 1 trace."),
        path: error.path,
      };
    }
    return failure("json", `Invalid JSON in ${file}.`, "Provide a complete UTF-8 JSON trace.");
  }
}

export function writeTrace(file: string, trace: Trace, option = "--record") {
  try {
    publishTrace(file, trace);
  } catch (error) {
    if (error instanceof RangeError)
      return failure("write", "Cannot save trace within 16 MiB.", "Use a shorter match.");
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      return failure("write", `Path already exists: ${file}.`, `Choose a new filename for ${option}.`);
    }
    return failure("write", `Cannot create ${file}.`, "Use a writable directory with hard link support.");
  }
}

/** A project import still waits, but nothing is left that could finish it. */
export class ImportStalled extends Error {}

export function gameFailure(error: unknown, local: boolean) {
  if (error instanceof ImportStalled)
    return failure(
      "game",
      "The project import never finished.",
      "Check top-level await in simwren.ts and its imports.",
    );
  if (error instanceof EarlyExit)
    return failure(
      "game",
      "The process ended before the command had a result.",
      "Check simwren.ts and its imports for process.exit or for a promise that never settles.",
    );
  const reason = error instanceof TraceValidationError ? error.message : "Cannot load or run the game.";
  return failure(
    "game",
    reason,
    local
      ? "Run from a trusted game directory. Check the default export in simwren.ts and its rules."
      : "Check the game module and its rule outputs, then retry.",
  );
}

/** Write text from the compiler or the project to stderr. Keep its lines and escape other controls. */
export function printDetail(text: string) {
  console.error(text.split(/\r?\n/).map(escapeControls).join("\n"));
}

/**
 * Describe an error from project code. Its message can hold private state, so only stderr shows it.
 * A reload prints the detail itself and calls `gameFailure`.
 */
export function projectFailure(error: unknown) {
  // These errors already give a precise reason.
  if (![ImportStalled, EarlyExit, TraceValidationError].some(known => error instanceof known))
    printDetail(errorDetail(error));
  return gameFailure(error, true);
}

/** Describe an error that a playtest threw. The tick is known only if it came from the match. */
export function thrownFailure(error: unknown, match: ThrownMatch | undefined, local: boolean) {
  const failed = local ? projectFailure(error) : gameFailure(error, false);
  if (!match || match.tick === null) return failed;
  const { tick } = match;
  const invalid = error instanceof TraceValidationError;
  return {
    ...failed,
    reason: invalid
      ? `${failed.reason}. The match stopped at tick ${tick}.`
      : `${failed.reason} The rules, a bot or a check threw at tick ${tick}.`,
    ...(local
      ? {
          nextStep: invalid
            ? "Use plain JSON data for states and commands."
            : "Check the rules, bots and checks. Stderr shows the error.",
        }
      : {}),
    tick,
  };
}

/** Report a match that replays differently, with the first tick and field that changed. */
export function replayChanged(divergence?: Divergence) {
  return {
    ...failure(
      "repeatability",
      `${divergenceReason(divergence)}.`,
      "Check the initial state and rules for clocks, random values and variables outside the state.",
    ),
    // A project supplies this object. Copy only the fields that cannot hold game state.
    ...(divergence && { tick: divergence.tick, path: divergence.path }),
  };
}

/** Save the completed steps of a failed match. Without a match there is nothing to save. */
function recordFailure(
  file: string,
  failed: ReturnType<typeof failure> & { tick?: number },
  trace: Trace | undefined,
) {
  if (!trace) return { ...failed, traceRecorded: false };
  const error = writeTrace(file, trace, "--record-failure");
  if (error) {
    return {
      ...failed,
      traceRecorded: false,
      traceError: error,
      nextStep: `${error.reason} ${error.nextStep}`,
    };
  }
  // The trace of a refused, thrown or mutated tick ends one step earlier.
  const last = Math.min(failed.tick ?? Infinity, trace.steps.length);
  // Never suggest replay for `repeatability`. It uses the real clock and a new process, so it can pass.
  const inspect = `Inspect the private trace with inspect FILE --tick ${last}.`;
  return {
    ...failed,
    traceRecorded: true,
    nextStep:
      failed.code === "budget" || failed.code === "assertion" ? inspect : `${failed.nextStep} ${inspect}`,
  };
}

/** Explain a replay result as `simwren replay --json` reports it. The dev debugger shows the same JSON. */
export function describeReplay(result: Replay): CommandResult {
  if ("nextStep" in result) return result;
  if (result.ok) {
    return result.restored
      ? {
          ...result,
          note: "The trace comes from a room with restored saved progress. Replay started from its recorded initial state.",
        }
      : result;
  }
  const reason =
    result.code === "input" ? result.reason : `Replay differs at tick ${result.tick}, ${result.path}.`;
  return { ...result, reason, nextStep: `Run inspect on the same trace with --tick ${result.tick}.` };
}

export function matchCommands(defaultGame: MatchOperations, ...others: MatchOperations[]): Command[] {
  const local = defaultGame.gameId === undefined;
  const games = [defaultGame, ...others];
  const choices = games.map(game => game.gameId).join(", ");
  return [
    {
      name: "playtest",
      help: local
        ? "playtest [--seed N] [--record FILE] [--record-failure FILE] [--json]\n    Run the project's bots. --seed needs a start(seed) setting."
        : [
            "playtest [--game ID] [--seed SEED] [--record FILE] [--record-failure FILE] [--json]",
            ...games.map(
              game =>
                `    ${game.gameId}${game === defaultGame ? " (default)" : ""} — ${game.seedHelp ?? "no --seed"}`,
            ),
          ].join("\n"),
      options: [...(local ? [] : ["game"]), "seed", "record", "record-failure"],
      async run({ options }) {
        const id = options.get("game") ?? defaultGame.gameId;
        const game = games.find(candidate => candidate.gameId === id);
        if (!game) return failure("usage", "Unknown --game.", `Choose one of ${choices}.`);
        const seed = options.get("seed");
        if (seed !== undefined && !local && !game.seedHelp) {
          return failure("usage", `${id} does not accept --seed.`, "Omit --seed or choose a seeded game.");
        }
        const destination = options.get("record-failure");
        const fail = (failed: Parameters<typeof recordFailure>[1], trace?: Trace) =>
          destination ? recordFailure(destination, failed, trace) : failed;
        let match: Playtest;
        let thrown: ThrownMatch | undefined;
        try {
          match = await game.playtest(seed, value => {
            thrown = value;
          });
        } catch (error) {
          return fail(thrownFailure(error, thrown, local), destination ? thrown?.trace() : undefined);
        }
        if ("code" in match) return match.code === "usage" ? match : fail(match);
        const { result, summary, trace } = match;
        // A match with an invalid setup never started.
        if (!result.ok) return fail(matchFailure(result), result.code === "config" ? undefined : trace);
        if (!summary.ok) {
          return fail(replayChanged(summary.divergence), trace);
        }
        const file = options.get("record");
        if (file) {
          const error = writeTrace(file, trace);
          if (error) return error;
        }
        return { ...summary, ok: true };
      },
    },
    {
      name: "replay",
      help: local
        ? "replay FILE [--seed N] [--json]\n    Check the game ID and replay with the recorded seed when present. Supply --seed for older seeded traces."
        : "replay FILE [--json]\n    Use the recorded gameId and any recorded seed.",
      argument: "a trace file",
      ...(local ? { options: ["seed"] } : {}),
      async run({ argument, options }) {
        const data = readTrace(argument);
        if (!data.ok) return data;
        const game = local ? defaultGame : games.find(candidate => candidate.gameId === data.trace.gameId);
        if (!game) {
          return failure(
            "unknown-game",
            `Unsupported gameId in ${argument}.`,
            `Use a trace for one of ${choices}.`,
          );
        }
        try {
          return describeReplay(await game.replay(data.trace, options.get("seed")));
        } catch (error) {
          return local ? projectFailure(error) : gameFailure(error, false);
        }
      },
    },
    {
      name: "inspect",
      help: [
        "inspect FILE (--tick N [--changes] | --path PATH [--from N] [--to N]) [--json]",
        "Read private trace data without running game rules.",
        "--changes lists the fields that differ from the tick before.",
        "--path lists each tick where one value changed, for example --path '$.players[0].score'.",
      ].join("\n    "),
      argument: "a trace file",
      options: ["tick", "path", "from", "to"],
      flags: ["changes"],
      run({ argument, options }) {
        const path = options.get("path");
        const other = ["tick", "changes"].find(key => options.has(key));
        if (path !== undefined && other) {
          return failure("usage", `Cannot use --${other} with --path.`, "Choose one of --tick or --path.");
        }
        const ticks: Record<string, number | undefined> = {};
        for (const key of path === undefined ? ["tick"] : ["from", "to"]) {
          const value = options.get(key);
          if (path !== undefined && value === undefined) continue;
          const tick = Number(value);
          if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(tick)) {
            return failure(
              "usage",
              `Invalid or absent --${key}.`,
              `Provide a non-negative integer such as --${key} 0.`,
            );
          }
          ticks[key] = tick;
        }
        if (path === undefined && (options.has("from") || options.has("to"))) {
          return failure("usage", "Use --from and --to only with --path.", "Add --path or omit the range.");
        }
        const data = readTrace(argument);
        if (!data.ok) return data;
        if (path !== undefined) {
          try {
            return { ok: true, ...traceTimeline(data.trace, path, ticks) };
          } catch (error) {
            if (!(error instanceof RangeError)) throw error;
            return failure("usage", error.message, "Run inspect with --tick N to see the fields of a state.");
          }
        }
        const { tick = 0 } = ticks;
        if (tick > data.trace.steps.length) {
          return failure(
            "usage",
            `Cannot inspect tick ${tick}.`,
            `Choose a tick from 0 to ${data.trace.steps.length}.`,
          );
        }
        const { inputs, expectedState } = inspectTick(data.trace, tick);
        if (options.has("changes")) {
          const { initialState, steps } = data.trace;
          const before = tick > 1 ? steps[tick - 2]?.expectedState : initialState;
          const changes = changedFields(before, expectedState, 201);
          return {
            ok: true,
            tick,
            inputs,
            changes: changes.slice(0, 200),
            ...(changes.length > 200 ? { changesTruncated: true } : {}),
          };
        }
        return { ok: true, tick, inputs, expectedState };
      },
    },
  ];
}
