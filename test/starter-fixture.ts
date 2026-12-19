import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";

export function workspace(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "simwren starter "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function buildStarter(cwd: string) {
  const options = { cwd, encoding: "utf8", timeout: 30000 } as const;
  // Use npm ci's local tools even when the registry cache is empty.
  const cli = process.env.npm_execpath;
  execFileSync(
    cli ? process.execPath : "npm",
    [
      ...(cli ? [cli] : []),
      "install",
      "--offline",
      "--no-save",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      resolve("node_modules/typescript"),
      resolve("node_modules/@types/node"),
    ],
    options,
  );
  execFileSync(join(cwd, "node_modules/.bin/tsc"), [], options);
  return options;
}
