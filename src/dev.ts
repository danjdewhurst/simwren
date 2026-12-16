import { promisify } from "node:util";
import { execFile, type ChildProcess } from "node:child_process";
import { listenHost } from "./server/listen.ts";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assetFiles } from "./server/assets.ts";
import { roomClientFiles } from "./server/client-files.ts";
import { requireLocalHost } from "./server.ts";
import type { Project } from "./project.ts";

function failure(reason: string, nextStep: string, diagnostics = "") {
  return { ok: false as const, code: "build", reason, nextStep, diagnostics };
}

/** Compile the trusted game directory before importing rules or serving any assets. */
export async function buildProject() {
  const compiler = "node_modules/typescript/bin/tsc";
  try {
    for (const file of [
      "package.json",
      "tsconfig.json",
      "simwren.ts",
      "game.ts",
      "client.ts",
      "index.html",
    ]) {
      if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
        return failure(`Missing project file: ${file}.`, "Restore the file or run from the game directory.");
      }
    }
    if (JSON.parse(readFileSync("package.json", "utf8"))?.type !== "module") {
      return failure("Expected an ESM project.", 'Set "type": "module" in package.json.');
    }
    if (!statSync(compiler, { throwIfNoEntry: false })?.isFile()) {
      return failure("TypeScript is missing.", "Install typescript@7 and @types/node locally with npm.");
    }
  } catch {
    return failure("Cannot read the project.", "Check file permissions and the JSON in package.json.");
  }

  let child: ChildProcess | undefined;
  let cancelled = false;
  const stop = () => {
    cancelled = true;
    child?.kill("SIGKILL");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let result: { stdout: string };
  try {
    const compilerRun = promisify(execFile)(
      process.execPath,
      [
        compiler,
        "--project",
        "tsconfig.json",
        // TypeScript treats --strict as a default. Explicit tsconfig overrides otherwise win.
        "--strict",
        "--alwaysStrict",
        "--noImplicitAny",
        "--noImplicitThis",
        "--strictBindCallApply",
        "--strictBuiltinIteratorReturn",
        "--strictFunctionTypes",
        "--strictNullChecks",
        "--strictPropertyInitialization",
        "--useUnknownInCatchVariables",
        "--noCheck",
        "false",
        "--noEmitOnError",
        "--pretty",
        "false",
        "--rootDir",
        ".",
        "--listFiles",
        "--listEmittedFiles",
      ],
      { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
    );
    child = compilerRun.child;
    child.stdin?.end();
    result = await compilerRun;
    if (cancelled) return failure("Build stopped.", "Retry the command.");
  } catch (error) {
    const output = error as { stdout?: string; stderr?: string };
    return failure(
      cancelled ? "Build stopped." : "TypeScript compilation failed.",
      "Check the compiler diagnostics and local dependencies, then retry.",
      [output.stdout, output.stderr].filter(Boolean).join("\n"),
    );
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  // A successful tsc can still skip inputs or emit nothing. Never fall back to a previous build.
  const files = new Set(result.stdout.split(/\r?\n/).map(line => resolve(line)));
  for (const source of ["client.ts", "game.ts", "simwren.ts"]) {
    if (!files.has(resolve(source)))
      return failure(
        "TypeScript did not check " + source + ".",
        "Include the root game, project and client files in tsconfig.json.",
      );
  }
  const prefix = "TSFILE: ";
  const emitted = new Set(
    result.stdout
      .split(/\r?\n/)
      .filter(line => line.startsWith(prefix))
      .map(line => resolve(line.slice(prefix.length))),
  );
  for (const file of ["dist/client.js", "dist/game.js", "dist/simwren.js"]) {
    if (!emitted.has(resolve(file))) {
      return failure(
        `TypeScript did not emit ${file}.`,
        "Include all project sources and emit to dist in tsconfig.json.",
      );
    }
  }
  return { ok: true as const };
}

function browserFiles(): Parameters<Project["createHost"]>[0] {
  return {
    "/": ["text/html", "index.html"],
    "/client.js": ["text/javascript", "dist/client.js"],
    "/simwren-ui.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/ui"))],
    "/simwren-level.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/level"))],
    "/simwren-assets.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/assets"))],
    "/simwren-audio.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/audio"))],
    "/simwren-predict.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/predict"))],
    ...assetFiles(),
  };
}

/** Start one local room after a successful build. The caller owns shutdown. */
export async function startDevHost(project: Project, port = 0) {
  return listenLocal(
    project.createHost({
      ...browserFiles(),
      "/simwren-client.js": ["text/javascript", fileURLToPath(import.meta.resolve("simwren/client"))],
    }),
    port,
  );
}

export function privateHost(project: Project) {
  if (!project.createRoomHost) throw new Error("Project has no private host.");
  return project.createRoomHost({ ...browserFiles(), ...roomClientFiles() });
}

export function listenLocal(host: Parameters<typeof listenHost>[0], port: number) {
  requireLocalHost(host.server);
  return listenHost(host, port, "127.0.0.1");
}
