export type CommandResult =
  | { ok: true; [field: string]: unknown }
  | { ok: false; code: string; reason: string; nextStep: string; [field: string]: unknown };

export interface Command {
  name: string;
  /** Full command syntax, including the command name, for root and command help. */
  help: string;
  /** Name of the single required positional argument, if any. */
  argument?: string;
  /** Each option takes one non-empty value. */
  options?: readonly string[];
  /** Each flag takes no value. A given flag appears in `options` with the value "true". */
  flags?: readonly string[];
  run: (args: {
    argument: string;
    options: ReadonlyMap<string, string>;
  }) => CommandResult | Promise<CommandResult>;
}

function dispatch(
  args: string[],
  commands: readonly Command[],
  invocation: string,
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
  if (name === "--help") {
    if (rest.length) return usage("Unexpected arguments after --help.");
    const names = commands.map(command => `  ${command.help}`);
    return { ok: true, help: [`Usage: ${invocation} [--json] --help`, ...names].join("\n") };
  }
  const command = commands.find(item => item.name === name);
  if (!command) return usage("Unknown command or option.");
  if (rest.length === 1 && rest[0] === "--help") return { ok: true, help: command.help };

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
        return usage(`Unknown option for ${name}.`);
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
  return command.run({ argument, options });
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
  let result: CommandResult;
  try {
    result = await dispatch([...argv], commands, invocation);
    if (json) process.stdout.write(JSON.stringify(result) + "\n");
    else if (result.ok) process.stdout.write((result.help ?? JSON.stringify(result, null, 2)) + "\n");
  } catch {
    result = {
      ok: false,
      code: "operation",
      reason: "The command failed unexpectedly.",
      nextStep: "Check the command inputs and retry.",
    };
    if (json) process.stdout.write(JSON.stringify(result) + "\n");
  }
  if (!result.ok) {
    console.error(escapeControls(`${result.reason} ${result.nextStep}`));
    process.exitCode = result.code === "usage" ? 2 : 1;
  }
  // A ready host outlives its result. It ends the process itself after a stop signal.
  if (!(result.ok && result.ready)) exitSoon();
}
