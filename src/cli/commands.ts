import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { inspectTick, type replayTrace } from "../testing/replay.ts";
import { type Trace, TraceValidationError, validateTrace } from "../testing/trace.ts";
import { maxTraceBytes, publishTrace } from "../trace-file.ts";
import type { Command } from "./cli.ts";

interface Match {
  trace: Trace;
  summary: { ok: boolean };
  result: { ok: true } | { ok: false; code: string; tick: number; reason: string };
}

type Replay = ReturnType<typeof replayTrace> | undefined;

interface MatchOperations {
  playtest(): Promise<Match>;
  replay(trace: Trace): Promise<Replay>;
}

function failure(code: string, reason: string, nextStep: string) {
  return { ok: false as const, code, reason, nextStep };
}

function readTrace(file: string) {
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

function writeTrace(file: string, trace: Trace) {
  try {
    publishTrace(file, trace);
  } catch (error) {
    if (error instanceof RangeError)
      return failure("write", "Cannot save trace within 16 MiB.", "Use a shorter match.");
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      return failure("write", `Path already exists: ${file}.`, "Choose a new filename for --record.");
    }
    return failure("write", `Cannot create ${file}.`, "Use a writable directory with hard link support.");
  }
}

function gameFailure(error: unknown) {
  const reason = error instanceof TraceValidationError ? error.message : "Cannot load or run the game.";
  return failure("game", reason, "Check the game module and its rule outputs, then retry.");
}

export function matchCommands(operations: MatchOperations): Command[] {
  return [
    {
      name: "playtest",
      help: "playtest [--record FILE] [--json]",
      options: ["record"],
      async run({ options }) {
        let match: Match;
        try {
          match = await operations.playtest();
        } catch (error) {
          return gameFailure(error);
        }
        const { result, summary, trace } = match;
        if (!result.ok) {
          return {
            ...failure(
              result.code,
              `Tick ${result.tick}: ${result.reason}.`,
              "Check the bots and game rules.",
            ),
            tick: result.tick,
          };
        }
        if (!summary.ok) {
          return failure(
            "repeatability",
            "The final state changed on replay.",
            "Check the rules for nondeterminism.",
          );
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
      help: "replay FILE [--json]",
      argument: "a trace file",
      async run({ argument }) {
        const data = readTrace(argument);
        if (!data.ok) return data;
        let result: Replay;
        try {
          result = await operations.replay(data.trace);
        } catch (error) {
          return gameFailure(error);
        }
        if (!result) {
          return failure(
            "unknown-game",
            `Unsupported gameId in ${argument}.`,
            "Use a trace for a registered game.",
          );
        }
        if (result.ok) return result;
        const reason =
          result.code === "input" ? result.reason : `Replay differs at tick ${result.tick}, ${result.path}.`;
        return { ...result, reason, nextStep: `Run inspect on the same trace with --tick ${result.tick}.` };
      },
    },
    {
      name: "inspect",
      help: "inspect FILE --tick N [--json]",
      argument: "a trace file",
      options: ["tick"],
      run({ argument, options }) {
        const value = options.get("tick");
        const tick = Number(value);
        if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(tick)) {
          return failure(
            "usage",
            "Invalid or absent --tick.",
            "Provide a non-negative integer such as --tick 0.",
          );
        }
        const data = readTrace(argument);
        if (!data.ok) return data;
        if (tick > data.trace.steps.length) {
          return failure(
            "usage",
            `Cannot inspect tick ${tick}.`,
            `Choose a tick from 0 to ${data.trace.steps.length}.`,
          );
        }
        return { ok: true, ...inspectTick(data.trace, tick) };
      },
    },
  ];
}
