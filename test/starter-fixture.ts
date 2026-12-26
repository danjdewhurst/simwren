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

/** Change the compiler settings of a new project. */
export function configure(
  cwd: string,
  { compilerOptions = {}, ...rest }: { compilerOptions?: object; include?: string[] },
) {
  const file = join(cwd, "tsconfig.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(config, rest);
  Object.assign(config.compilerOptions, compilerOptions);
  writeFileSync(file, JSON.stringify(config));
}

/** Check only the project's own code. The create and package tests check the library declarations. */
export function skipLibraries(cwd: string) {
  configure(cwd, { compilerOptions: { skipLibCheck: true } });
}

const unchecked = {
  include: ["**/*.ts"],
  compilerOptions: { noCheck: true, noResolve: true, types: [], lib: ["es5"] },
};

/**
 * Compile without type checks, for a project whose types another test checks. The compiler writes the same files
 * but reads no declarations, which take most of its time. It also follows no import, so name every source.
 */
export function emitOnly(cwd: string) {
  configure(cwd, unchecked);
}

/**
 * Let the CLI compile a project without type checks, for a project whose types another step checks. The CLI turns
 * noCheck off, so replace its compiler with a script that runs the real one with the options of `emitOnly`.
 */
export function skipTypeChecks(cwd: string) {
  const project = "unchecked.json";
  const compilerOptions = { ...unchecked.compilerOptions, rootDir: "." };
  writeFileSync(
    join(cwd, project),
    JSON.stringify({ extends: "./tsconfig.json", ...unchecked, compilerOptions }),
  );
  const compiler = join(cwd, "node_modules/typescript");
  rmSync(compiler, { recursive: true });
  mkdirSync(join(compiler, "bin"), { recursive: true });
  const args = [join(tools[0] ?? "", "bin/tsc"), "--project", project, "--listFiles", "--listEmittedFiles"];
  writeFileSync(
    join(compiler, "bin/tsc"),
    `import { spawnSync } from "node:child_process";
process.exitCode = spawnSync(process.execPath, ${JSON.stringify(args)}, { stdio: "inherit" }).status;`,
  );
}

export function buildStarter(cwd: string) {
  const options = { cwd, encoding: "utf8", timeout: 30000 } as const;
  linkStarter(cwd);
  skipLibraries(cwd);
  execFileSync(join(cwd, "node_modules/.bin/tsc"), [], options);
  return options;
}
