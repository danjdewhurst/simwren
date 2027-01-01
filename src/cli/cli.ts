import { readFileSync } from "node:fs";
import { setTimeout as delay, setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export type CommandResult =
  | { ok: true; [field: string]: unknown }
  | { ok: false; code: string; reason: string; nextStep: string; [field: string]: unknown };

export interface Command {
  name: string;
  /**
   * Full command syntax, including the command name, for root and command help. Start each syntax line in the
   * first column and indent the description by four spaces.
   */
  help: string;
  /** Name of the single required positional argument, if any. */
  argument?: string;
  /** Positional actions that also accept --help after their name. */
  actions?: readonly string[];
  /** Each option takes one non-empty value. */
  options?: readonly string[];
  /** Each flag takes no value. A given flag appears in `options` with the value "true". */
  flags?: readonly string[];
  run: (args: {
    argument: string;
    options: ReadonlyMap<string, string>;
  }) => CommandResult | Promise<CommandResult>;
  /**
   * Set this if `run` calls project code. It describes an error outside that call, such as a rejected promise
   * that nothing awaits, or an `EarlyExit`.
   */
  failure?: (error: unknown) => CommandResult;
}

/** The process ends, but the command has no result yet. */
export class EarlyExit extends Error {}

/** The dispatcher answers these itself. They get the same help forms as a command. */
const builtIns = [
  {
    name: "help",
    help: "help [COMMAND] [--json]\n    Show all commands or the syntax of one. Also --help or -h.",
  },
  { name: "version", help: "version [--json]\n    Print the SDK version. Also --version or -v." },
];
const helpForms = new Set(["--help", "-h"]);
const versionForms = new Set<string | undefined>(["version", "--version", "-v"]);

export function sdkVersion(): string {
  // The package self-reference finds the same file from the source and from the build.
  return JSON.parse(readFileSync(fileURLToPath(import.meta.resolve("simwren/package.json")), "utf8")).version;
}

/** Quote a typed word on one line. Omit the text after `=`, because it can be private. */
function quoteWord(word: string) {
  let text = "";
  for (const char of word.replace(/=.*/s, "")) {
    const next = escapeControls(char);
    if (text.length + next.length > 40) return `"${text}…"`;
    text += next;
  }
  return `"${text}"`;
}

/** Count added, removed, changed and swapped neighbouring letters. */
function editDistance(from: string, to: string) {
  let before: number[] = [];
  let last = Array.from({ length: to.length + 1 }, (_, i) => i);
  for (let i = 1; i <= from.length; i++) {
    const row = [i];
    for (let j = 1; j <= to.length; j++) {
      const same = from[i - 1] === to[j - 1];
      let cost = Math.min((last[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (last[j - 1] ?? 0) + (same ? 0 : 1));
      if (i > 1 && j > 1 && from[i - 1] === to[j - 2] && from[i - 2] === to[j - 1])
        cost = Math.min(cost, (before[j - 2] ?? 0) + 1);
      row.push(cost);
    }
    before = last;
    last = row;
  }
  return last[to.length] ?? 0;
}

/** Suggest a name only if it is close to the typed word and no other name is as close. */
function suggestion(word: string, names: readonly string[]) {
  const typed = word.replace(/=.*/s, "").replace(/^-+/, "").toLowerCase();
  // No name is this long. The limit also bounds the comparison.
  if (typed.length < 2 || typed.length > 30) return "";
  const limit = typed.length > 5 ? 2 : 1;
  const close = names
    .map(name => ({ name, distance: editDistance(typed, name.replace(/^-+/, "")) }))
    .filter(({ distance }) => distance <= limit)
    .sort((a, b) => a.distance - b.distance);
  const [best, second] = close;
  return best && best.distance !== second?.distance ? ` Did you mean "${best.name}"?` : "";
}

/** Name an option that the command cannot use. `flags` and `options` have no leading dashes. */
function optionProblem(
  token: string,
  where: string,
  flags: readonly string[],
  options: readonly string[] = [],
) {
  const [key = ""] = token.split("=", 1);
  if (key !== token && flags.some(flag => key === `--${flag}`)) return `${key} takes no value.`;
  const known = [...flags, ...options].map(name => `--${name}`);
  return `Unknown option ${quoteWord(token)}${where}.${suggestion(token, known)}`;
}

let guarding = false;
/** @internal True while an error outside a call fails the current command. Another handler must not report it too. */
export const isGuarded = () => guarding;

/** Project code can start work that nothing awaits, or end the process. Neither may look like a success. */
async function runGuarded(
  run: () => ReturnType<Command["run"]>,
  failure: NonNullable<Command["failure"]>,
  write: (result: CommandResult) => void,
) {
  let fail: (error: unknown) => void = () => {};
  const failed = new Promise<unknown>(resolve => {
    fail = resolve;
  }).then(failure);
  let result: CommandResult | undefined;
  // A failure that is already known says more than the early exit.
  const exit = () => write(result && !result.ok ? result : failure(new EarlyExit()));
  guarding = true;
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);
  process.on("exit", exit);
  try {
    result = await Promise.race([failed, (async () => run())()]);
    // Let rejections and work that is already due finish. A zero delay runs after earlier timers with that delay,
    // and the immediate after earlier immediates.
    await delay(0);
    await setImmediate();
    // Another error cannot hide why the command failed. Stderr shows both.
    return result.ok ? await Promise.race([failed, result]) : result;
  } finally {
    guarding = false;
    process.off("uncaughtException", fail);
    process.off("unhandledRejection", fail);
    process.off("exit", exit);
  }
}

function dispatch(
  args: string[],
  commands: readonly Command[],
  invocation: string,
  write: (result: CommandResult) => void,
): ReturnType<Command["run"]> {
  const usage = (reason: string): CommandResult => ({
    ok: false,
    code: "usage",
    reason,
    nextStep: `Run ${invocation} --help for usage.`,
  });
  if (args.indexOf("--json") !== args.lastIndexOf("--json")) return usage("Specify --json only once.");
  if (args[0] === "--json") args.shift();
  const name = args.shift();
  const rest = args.filter(arg => arg !== "--json");
  if (!name) return usage("Specify a command or --help.");
  const entries = [...commands, ...builtIns];
  const unknownCommand = (word: string) => {
    const names = entries.map(entry => entry.name);
    return usage(`Unknown command ${quoteWord(word)}.${suggestion(word, names)}`);
  };
  const extra = (word = "") =>
    usage(
      word.startsWith("-")
        ? optionProblem(word, ` for ${name}`, ["json"])
        : `Unexpected arguments after ${name}.`,
    );
  if (rest.length === 2 && helpForms.has(rest[1] ?? "")) {
    const target = commands.find(item => item.name === name && item.actions?.includes(rest[0] ?? ""));
    if (target) return { ok: true, help: target.help };
  }
  const wantsHelp = rest.length === 1 && helpForms.has(rest[0] ?? "");
  if (helpForms.has(name) || (name === "help" && !wantsHelp)) {
    const [topic] = rest;
    const topics = name === "help" ? 1 : 0;
    if (rest.length > topics) return extra(rest[topics]);
    if (topic === "") return usage("Empty argument.");
    if (topic !== undefined) {
      const entry = entries.find(item => item.name === topic);
      return entry ? { ok: true, help: entry.help } : unknownCommand(topic);
    }
    const names = entries.map(entry => entry.help.replace(/^(?=\S)/gm, "  "));
    return { ok: true, help: [`Usage: ${invocation} [--json] --help`, ...names].join("\n") };
  }
  if (wantsHelp) {
    const entry = entries.find(item => item.name === name);
    if (entry) return { ok: true, help: entry.help };
  }
  if (versionForms.has(name)) {
    if (rest.length) return extra(rest[0]);
    return { ok: true, version: sdkVersion() };
  }
  const command = commands.find(item => item.name === name);
  if (!command)
    return name.startsWith("-")
      ? usage(optionProblem(name, "", ["help", "version", "json"]))
      : unknownCommand(name);

  const options = new Map<string, string>();
  let argument = "";
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token) return usage("Empty argument.");
    if (token === "--json") continue;
    if (token.startsWith("-")) {
      const separator = token.indexOf("=");
      const key = token.slice(2, separator < 0 ? undefined : separator);
      if (token.startsWith("--") && separator < 0 && command.flags?.includes(key)) {
        if (options.has(key)) return usage(`Specify --${key} only once.`);
        options.set(key, "true");
        continue;
      }
      if (!token.startsWith("--") || !command.options?.includes(key)) {
        if (helpForms.has(token)) return usage(`Use ${name} ${token} without other arguments.`);
        const flags = [...(command.flags ?? []), "json"];
        return usage(optionProblem(token, ` for ${name}`, flags, command.options));
      }
      if (options.has(key)) return usage(`Specify --${key} only once.`);
      // An attached value can start with a dash without consuming another option.
      const value = separator < 0 ? args[++i] : token.slice(separator + 1);
      if (!value || (separator < 0 && value.startsWith("-"))) return usage(`Provide a value for --${key}.`);
      options.set(key, value);
    } else {
      if (!command.argument || argument) return usage(`Unexpected argument for ${name}.`);
      argument = token;
    }
  }
  if (command.argument && !argument) return usage(`Provide ${command.argument} for ${name}.`);
  const run = () => command.run({ argument, options });
  return command.failure ? runGuarded(run, command.failure, write) : run();
}

/**
 * Let short work finish, then end the process even if the project left a timer or socket open.
 * The timer does not delay a normal exit.
 */
export function exitSoon() {
  setTimeout(async () => {
    for (const stream of [process.stdout, process.stderr])
      await new Promise<void>(resolve => stream.write("", () => resolve()));
    process.exit();
  }, 2000).unref();
}

/** Show control and format characters as text, so a message cannot change the terminal. */
export function escapeControls(text: string) {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char => `\\u{${char.codePointAt(0)?.toString(16)}}`);
}

/** Only the process adapter writes streams or sets an exit status. */
export async function runCli(
  argv: readonly string[],
  commands: readonly Command[],
  invocation = "npm run --silent simwren --",
) {
  const json = argv.includes("--json");
  const write = (result: CommandResult) => {
    if (json) process.stdout.write(JSON.stringify(result) + "\n");
    else if (result.ok) {
      // Only the version forms print a bare version. A project summary can have a field with that name.
      const version = versionForms.has(argv[0]) ? result.version : undefined;
      process.stdout.write((result.help ?? version ?? JSON.stringify(result, null, 2)) + "\n");
    }
    if (!result.ok) {
      console.error(escapeControls(`${result.reason} ${result.nextStep}`));
      const code = result.code === "usage" ? 2 : 1;
      process.exitCode = code;
      // Project code can still call process.exit(0) before the process ends.
      process.once("exit", () => {
        process.exitCode ||= code;
      });
    }
  };
  let result: CommandResult;
  try {
    result = await dispatch([...argv], commands, invocation, write);
    write(result);
  } catch {
    result = {
      ok: false,
      code: "operation",
      reason: "The command failed unexpectedly.",
      nextStep: "Check the command inputs and retry.",
    };
    write(result);
  }
  // A ready host outlives its result. It ends the process itself after a stop signal.
  if (!(result.ok && result.ready)) exitSoon();
}
