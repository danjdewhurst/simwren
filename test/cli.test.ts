import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const main = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));
const moduleUrl = new URL("../src/cli/cli.ts", import.meta.url);
const stub = `
  import { runCli } from "${moduleUrl}";
  runCli(process.argv.slice(1), [{
    name: "read", argument: "file", help: "read FILE [--at INDEX]", options: ["at"],
    run({ argument, options }) {
      if (argument === "throw") throw new Error("private detail");
      if (argument === "missing") return {ok: false, code: "missing", reason: "File absent.", nextStep: "Check the path."};
      return {ok: true, file: argument, at: options.get("at")};
    }
  }]);
`;

function invoke(args: string[], withStub = false) {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-cli-"));
  try {
    const entry = withStub ? ["--input-type=module", "--eval", stub, "--"] : [main];
    const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", ...entry, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("root and command help work in fresh processes without invoking a handler", () => {
  const root = invoke(["--help"]);
  assert.equal(root.status, 0);
  assert.match(root.stdout, /Usage: npm run --silent simwren -- /);
  const registered = invoke(["--help"], true);
  assert.match(registered.stdout, /^ {2}read FILE \[--at INDEX\]$/m);
  assert.equal(root.stderr, "");
  const help = invoke(["read", "--help", "--json"], true);
  assert.equal(help.status, 0);
  assert.deepEqual(JSON.parse(help.stdout), { ok: true, help: "read FILE [--at INDEX]" });
  assert.equal(help.stderr, "");
});

test("dispatch passes arguments to a registered handler and separates diagnostics", () => {
  const result = invoke(["--json", "read", "my file", "--at", "4"], true);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, file: "my file", at: "4" });
  assert.equal(result.stderr, "");
  const plain = invoke(["read", "missing"], true);
  assert.equal(plain.status, 1);
  assert.equal(plain.stdout, "");
  assert.equal(plain.stderr, "File absent. Check the path.\n");
});

test("usage failures always produce one actionable JSON result and exit 2", () => {
  for (const args of [
    [],
    ["unknown"],
    ["--unknown"],
    ["read"],
    ["read", "a", "b"],
    ["read", "a", "--oops"],
    ["read", "a", "--at"],
    ["read", "a", "--at", "--json", "2"],
    ["read", "a", "--at", "2", "--at", "3"],
  ]) {
    const result = invoke(args.includes("--json") ? args : [...args, "--json"], args[0] === "read");
    assert.equal(result.status, 2);
    const failure = JSON.parse(result.stdout);
    assert.equal(failure.ok, false);
    assert.equal(failure.code, "usage");
    assert.equal(failure.nextStep, "Run npm run --silent simwren -- --help for usage.");
    assert(failure.reason);
    assert.equal(result.stderr, `${failure.reason} ${failure.nextStep}\n`);
  }
});

test("an empty command reports a missing command", () => {
  const result = invoke(["", "file", "--json"]);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).reason, "Specify a command or --help.");
});

test("operation failures exit 1 without exposing exceptions", () => {
  for (const [file, code] of [
    ["missing", "missing"],
    ["throw", "operation"],
  ] as const) {
    const result = invoke(["read", file, "--json"], true);
    assert.equal(result.status, 1);
    const failure = JSON.parse(result.stdout);
    assert.equal(failure.code, code);
    assert.equal(failure.ok, false);
    assert.equal(result.stderr, `${failure.reason} ${failure.nextStep}\n`);
    assert.doesNotMatch(result.stdout + result.stderr, /private detail|at .*:\d+/);
  }
});
