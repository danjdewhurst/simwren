import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { TestContext } from "node:test";

/** The compiler and types that npm ci installed for this checkout. */
export const tools = [resolve("node_modules/typescript"), resolve("node_modules/@types/node")];

export function workspace(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "simwren starter "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Link package folders into a project, as `npm install FOLDER...` does. The create test runs the real command. */
export function link(cwd: string, ...folders: string[]) {
  const modules = join(cwd, "node_modules");
  mkdirSync(join(modules, ".bin"), { recursive: true });
  for (const folder of folders) {
    const { name, bin = {} } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    mkdirSync(dirname(join(modules, name)), { recursive: true });
    symlinkSync(folder, join(modules, name), "junction");
    for (const [command, file] of Object.entries<string>(bin)) {
      chmodSync(join(folder, file), 0o755);
      symlinkSync(join(modules, name, file), join(modules, ".bin", command));
    }
  }
}

/** Link the SDK that create chose and the compiler. */
export function linkStarter(cwd: string) {
  const { dependencies } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  link(cwd, dependencies.simwren.slice("file:".length), ...tools);
}

/** Check only the project's own code. The create and package tests check the library declarations. */
export function skipLibraries(cwd: string) {
  const file = join(cwd, "tsconfig.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.compilerOptions.skipLibCheck = true;
  writeFileSync(file, JSON.stringify(config));
}

export function buildStarter(cwd: string) {
  const options = { cwd, encoding: "utf8", timeout: 30000 } as const;
  linkStarter(cwd);
  skipLibraries(cwd);
  execFileSync(join(cwd, "node_modules/.bin/tsc"), [], options);
  return options;
}
