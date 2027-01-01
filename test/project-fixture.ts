import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import type { TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { runCli } from "../src/cli/cli.ts";
import { projectCommands } from "../src/cli/project.ts";
import { capture, parseResult } from "./cli-process.ts";
import { packageFiles } from "./package-files.ts";

export const config = {
  compilerOptions: {
    target: "ES2023",
    module: "NodeNext",
    types: ["node"],
    strict: true,
    rewriteRelativeImportExtensions: true,
    outDir: "dist",
    // Library checks quadruple each compile. The package tests keep one full check of the published types.
    skipLibCheck: true,
  },
};
export const html = `<script type="importmap">{"imports":{"simwren/client":"/simwren-client.js"}}</script>
<script type="module" src="/client.js"></script>`;
export const client = `import { connect } from "simwren/client";
connect<string, number>(snapshot => document.body.textContent = snapshot.state, () => {});`;
export const game = readFileSync("test/consumer/game.ts", "utf8");
export const entry = `console.log("project loaded");\n${readFileSync("test/consumer/simwren.ts", "utf8")}`;

/** The match that `simwren playtest --record` saves for this game. */
export const trace = JSON.stringify({
  version: 1,
  gameId: "consumer",
  rulesRevision: "1",
  initialState: { hidden: 0 },
  steps: [{ inputs: [1, null], expectedState: { hidden: 1 } }],
});

// Report the current files of dist as a fresh build.
const listDist = `import { readdirSync } from "node:fs";
import { resolve } from "node:path";
for (const name of ["simwren.ts", "game.ts", "client.ts"]) console.log(resolve(name));
for (const name of readdirSync("dist", { recursive: true }))
  if (name.endsWith(".js")) console.log("TSFILE: " + resolve("dist", name));`;

const manifest = JSON.parse(readFileSync("package.json", "utf8"));

/** Install only files from the package allowlist, with offline links to npm ci dependencies. */
function installSdk(modules: string) {
  mkdirSync(join(modules, "@types"), { recursive: true });
  for (const path of ["package.json", ...packageFiles()])
    cpSync(path, join(modules, "simwren", path), { recursive: true });
  linkDependencies(modules);
}

function linkDependencies(modules: string) {
  for (const name of ["typescript", ...Object.keys(manifest.dependencies)])
    symlinkSync(resolve("node_modules", name), join(modules, name), "junction");
}

/** A standalone game directory with the packed SDK files and offline links to dependencies. */
export function fixture(t: { after(hook: () => void): void }, install = installSdk) {
  // macOS links /var to /private/var. A process in the directory sees only the real path.
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "simwren dev ")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = (name: string) => join(cwd, name);
  const write = (name: string, source: string) => writeFileSync(file(name), source);

  install(file("node_modules"));
  const bin = file(`node_modules/simwren/${manifest.bin.simwren}`);
  write("package.json", '{"type":"module","private":true}');

  /** Restore the valid sources, for tests that share a fixture. */
  function reset() {
    write("tsconfig.json", JSON.stringify(config));
    write("simwren.ts", entry);
    write("game.ts", game);
    write("client.ts", client);
    write("index.html", html);
  }
  reset();

  /**
   * Replace TypeScript, for tests that do not depend on the compiled code. Node runs simwren.ts itself, and
   * only the page reads dist. The default keeps the dist of an earlier build or uses empty modules.
   */
  function stubCompiler(source = listDist) {
    rmSync(file("node_modules/typescript"), { recursive: true });
    mkdirSync(file("node_modules/typescript/bin"), { recursive: true });
    write("node_modules/typescript/bin/tsc", source);
    mkdirSync(file("dist"), { recursive: true });
    for (const name of ["simwren", "game", "client"])
      if (!existsSync(file(`dist/${name}.js`))) write(`dist/${name}.js`, "");
  }

  function read(child: { status: number | null; stdout: string; stderr: string }, status: number) {
    assert.equal(child.status, status, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.ok, status === 0);
    if (status) assert(result.nextStep && child.stderr.includes(result.nextStep));
    return { result, stderr: child.stderr };
  }
  function run(args: string[], status = 0) {
    const child = spawnSync(process.execPath, [bin, ...args, "--json"], {
      cwd,
      encoding: "utf8",
      timeout: 45_000,
    });
    assert.ifError(child.error);
    return read(child, status);
  }
  /** Like `run`, but other work can go on until the command ends. */
  async function start(args: string[], status = 0) {
    const child = spawn(process.execPath, [bin, ...args, "--json"], { cwd, timeout: 45_000 });
    const [stdout, stderr] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      once(child, "close"),
    ]);
    return read({ status: child.exitCode, stdout, stderr }, status);
  }
  return { cwd, file, write, bin, run, start, reset, stubCompiler };
}

let shared: string | undefined;
/**
 * A game directory that links to one copy of the SDK for this process. Node then loads the SDK once for
 * all of them. Use `fixture` where the place of the SDK in the project matters or a test edits its files.
 */
export function linkedFixture(t: { after(hook: () => void): void }) {
  if (!shared) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "simwren sdk ")));
    process.on("exit", () => rmSync(root, { recursive: true, force: true }));
    shared = join(root, "node_modules");
    installSdk(shared);
  }
  const sdk = join(shared, "simwren");
  return fixture(t, modules => {
    mkdirSync(join(modules, "@types"), { recursive: true });
    symlinkSync(sdk, join(modules, "simwren"), "junction");
    linkDependencies(modules);
  });
}

/** Run a project command in this process, for a result that needs neither a build nor the project. */
export async function commandHere(args: string[], status = 0) {
  return parseResult(await capture(() => runCli([...args, "--json"], projectCommands(), "simwren")), status);
}

/** Run commands of the installed SDK in this process and directory. Use it only where the launch is not under test. */
export async function installedCommands({ cwd, file }: Pick<ReturnType<typeof fixture>, "cwd" | "file">) {
  const load = (name: string) =>
    import(pathToFileURL(file(`node_modules/simwren/dist/src/cli/${name}`)).href);
  const project: typeof import("../src/cli/project.ts") = await load("project.js");
  const { screenshot }: typeof import("../src/cli/screenshot.ts") = await load("screenshot.js");
  const commands = [...project.projectCommands(), screenshot];
  let key = 1;
  return async (t: TestContext, name: string, options: Record<string, string> = {}, argument = "") => {
    const home = process.cwd();
    process.chdir(cwd);
    const lines: unknown[] = [];
    const print = (...values: unknown[]) => void lines.push(...values);
    const consoles = [t.mock.method(console, "error", print), t.mock.method(console, "log", print)];
    try {
      // A new key makes Node read the edited project again. The command reports any error itself.
      await project.loadProject(++key).catch(() => {});
      lines.length = 0;
      const command = commands.find(item => item.name === name);
      assert(command, name);
      const result = await command.run({ argument, options: new Map(Object.entries(options)) });
      return { result, stderr: lines.join("\n") };
    } finally {
      for (const { mock } of consoles) mock.restore();
      process.chdir(home);
      // A host that starts by mistake would keep this process alive after the test fails.
      process.emit("SIGTERM");
    }
  };
}
