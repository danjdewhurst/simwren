import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const main = fileURLToPath(new URL("../examples/cli.ts", import.meta.url));
const moduleUrl = new URL("../src/cli/cli.ts", import.meta.url);
const stub = `
  import { runCli } from "${moduleUrl}";
  await runCli(process.argv.slice(1), [{
    name: "read", argument: "file", help: "read FILE [--at INDEX]", options: ["at", "as"],
    run({ argument, options }) {
      if (argument === "throw") throw new Error("private detail");
      if (argument === "missing") return {ok: false, code: "missing", reason: "File absent.", nextStep: "Check the path."};
      return {ok: true, file: argument, at: options.get("at")};
    }
  }]);
`;

export function invoke(args: string[], withStub = false, preload?: string) {
  const cwd = mkdtempSync(join(tmpdir(), "simwren-cli-"));
  try {
    const entry = withStub ? ["--input-type=module", "--eval", stub, "--"] : [main];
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

export function command(args: string[], status = 0, preload?: string) {
  const child = invoke([...args, "--json"], false, preload);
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

export function temporaryTrace(t: import("node:test").TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "simwren-match-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "my match.json");
}
