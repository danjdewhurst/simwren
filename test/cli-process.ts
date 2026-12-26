import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { format } from "node:util";

const main = fileURLToPath(new URL("../examples/cli.ts", import.meta.url));
/** Run the checkout CLI in a new process. */
export function invoke(args: string[], preload?: string) {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-cli-"));
  try {
    // Without the optimizing WebAssembly compiler, a short physics match uses a third of the CPU time.
    const entry = ["--liftoff-only", main];
    if (preload) entry.unshift("--import", "data:text/javascript," + encodeURIComponent(preload));
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", ...entry, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

interface Output {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Read a JSON result and check that the exit status and stderr agree with it. */
export function parseResult(child: Output, status = 0) {
  assert.equal(child.status, status, child.stderr || child.stdout);
  const result = JSON.parse(child.stdout);
  assert.equal(result.ok, status === 0);
  if (status === 0) assert.equal(child.stderr, "");
  else {
    assert(result.reason && result.nextStep);
    assert.equal(child.stderr, `${result.reason} ${result.nextStep}\n`);
    if (status === 2) assert.equal(result.code, "usage");
  }
  return result;
}

/** Run a checkout command in a new process. */
export function command(args: string[], status = 0, preload?: string) {
  return parseResult(invoke([...args, "--json"], preload), status);
}

/** Run a step with other environment variables. An undefined value removes one. */
export async function withEnv<Result>(env: NodeJS.ProcessEnv, step: () => Promise<Result>) {
  const set = (values: NodeJS.ProcessEnv) => {
    for (const [name, value] of Object.entries(values))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  };
  const before = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
  set(env);
  return step().finally(() => set(before));
}

/** Collect what the CLI writes in this process. Calls must not overlap. */
export async function capture(run: () => Promise<unknown>): Promise<Output> {
  const output = { stdout: "", stderr: "" };
  const { exitCode } = process;
  const exits = process.listeners("exit");
  const write = (stream: "stdout" | "stderr") => (text: string) => {
    output[stream] += text;
    return true;
  };
  const print = (method: "log" | "info" | "debug" | "error" | "warn", stream: "stdout" | "stderr") =>
    mock.method(console, method, (...values: unknown[]) => write(stream)(`${format(...values)}\n`));
  const mocks = [
    mock.getter(process, "stdout", () => ({ write: write("stdout") })),
    mock.getter(process, "stderr", () => ({ write: write("stderr") })),
    print("log", "stdout"),
    print("info", "stdout"),
    print("debug", "stdout"),
    print("error", "stderr"),
    print("warn", "stderr"),
    // The CLI ends its process two seconds after a result. That would stop the test runner.
    mock.method(globalThis, "setTimeout", () => ({ unref() {} })),
  ];
  process.exitCode = undefined;
  try {
    await run();
    return { status: Number(process.exitCode ?? 0), ...output };
  } finally {
    process.exitCode = exitCode;
    // A failed command keeps its exit status until the process ends, which here is the test runner.
    for (const listener of process.listeners("exit"))
      if (!exits.includes(listener)) process.off("exit", listener);
    for (const { mock } of mocks) mock.restore();
  }
}

let runs = 0;

/** Run the checkout CLI in this process. Use `invoke` to test the process itself. */
export function invokeHere(args: string[]) {
  return capture(async () => {
    const { argv } = process;
    process.argv = [process.execPath, main, ...args];
    try {
      // A new query runs the entry again. The modules that it imports keep their instances.
      await import(`${pathToFileURL(main)}?run=${runs++}`);
    } finally {
      process.argv = argv;
    }
  });
}

/** Run a checkout command in this process. A test can mock the game that it imports. */
export async function commandHere(args: string[], status = 0) {
  return parseResult(await invokeHere([...args, "--json"]), status);
}

export function temporaryTrace(t: import("node:test").TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "simwren-match-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "my match.json");
}
