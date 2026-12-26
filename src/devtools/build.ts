import { once } from "node:events";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

// TypeScript can run its native compiler in a second process with inherited pipes.
function stopCompiler(child: ChildProcess) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const root = process.env.SystemRoot;
      if (!root || !isAbsolute(root)) return child.kill("SIGKILL");
      execFileSync(join(root, "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 5000,
      });
    } else {
      // Workers can retain the pipes and group after the launcher exits.
      process.kill(-child.pid, "SIGKILL");
    }
  } catch {
    child.kill("SIGKILL");
  }
}

function failure(reason: string, nextStep: string, diagnostics = "", inputs: string[] = []) {
  return { ok: false as const, code: "build", reason, nextStep, diagnostics, inputs };
}

/** Compile the trusted game directory before importing rules or serving any assets. */
export function buildProject() {
  return compile();
}

/** The watch host can stop its own compiler without signalling other builds. */
export async function compile(signal?: AbortSignal) {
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
    if (child) stopCompiler(child);
  };
  signal?.addEventListener("abort", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const output = { stdout: "", stderr: "" };
  try {
    const compilerRun = spawn(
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
      {
        detached: process.platform !== "win32",
        // The compiler names files by PWD. A shell can set it to a link or to another letter case.
        env: { ...process.env, PWD: process.cwd() },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child = compilerRun;
    // A failed spawn can omit its pipes and emit an asynchronous error.
    const closed = once(compilerRun, "close");
    let overflow = false;
    for (const stream of ["stdout", "stderr"] as const) {
      let bytes = 0;
      compilerRun[stream]?.setEncoding("utf8").on("data", (text: string) => {
        if (overflow) return;
        bytes += Buffer.byteLength(text);
        if (bytes > 4 * 1024 * 1024) {
          overflow = true;
          stopCompiler(compilerRun);
        } else output[stream] += text;
      });
    }
    const [code] = await closed;
    if (cancelled) return failure("Build stopped.", "Retry the command.");
    if (overflow || code !== 0) throw new Error("Compilation failed.");
  } catch {
    return failure(
      cancelled ? "Build stopped." : "TypeScript compilation failed.",
      "Check the compiler diagnostics and local dependencies, then retry.",
      [output.stdout, output.stderr].filter(Boolean).join("\n"),
      sourceInputs(output.stdout),
    );
  } finally {
    signal?.removeEventListener("abort", stop);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  // A successful tsc can still skip inputs or emit nothing. Never fall back to a previous build.
  const files = new Set(output.stdout.split(/\r?\n/).map(line => resolve(line)));
  const inputs = sourceInputs(output.stdout);
  for (const source of ["client.ts", "game.ts", "simwren.ts"]) {
    if (!files.has(resolve(source)))
      return failure(
        "TypeScript did not check " + source + ".",
        "Include the root game, project and client files in tsconfig.json.",
        "",
        inputs,
      );
  }
  const prefix = "TSFILE: ";
  const emitted = new Set(
    output.stdout
      .split(/\r?\n/)
      .filter(line => line.startsWith(prefix))
      .map(line => resolve(line.slice(prefix.length))),
  );
  for (const file of ["dist/client.js", "dist/game.js", "dist/simwren.js"]) {
    if (!emitted.has(resolve(file))) {
      return failure(
        `TypeScript did not emit ${file}.`,
        "Include all project sources and emit to dist in tsconfig.json.",
        "",
        inputs,
      );
    }
  }
  return { ok: true as const, inputs, emitted: [...emitted] };
}

const inProject = (file: string, root = resolve(".") + sep) =>
  file.startsWith(root) && !file.slice(root.length).split(sep).includes("node_modules");

/**
 * The project files that tsc read, from `--listFiles`, and the local configs that tsconfig.json
 * extends. Dependencies and emitted files stay out.
 */
function sourceInputs(stdout: string) {
  const sources = stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => isAbsolute(line))
    .map(line => resolve(line));
  return [...new Set([...sources, ...configChain()])].filter(file => inProject(file));
}

/** Remove comments and trailing commas, which tsconfig files allow and JSON does not. */
function stripJsonComments(text: string) {
  let out = "";
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '"') {
      const start = at;
      for (at++; at < text.length && text[at] !== '"'; at++) if (text[at] === "\\") at++;
      out += text.slice(start, at + 1);
    } else if (char === "/" && text[at + 1] === "/") {
      while (at < text.length && text[at] !== "\n") at++;
      out += "\n";
    } else if (char === "/" && text[at + 1] === "*") {
      const end = text.indexOf("*/", at + 2);
      at = end < 0 ? text.length : end + 1;
      out += " ";
    } else out += char;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function isFile(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * `tsconfig.json` and each local file in its `extends` chain, as absolute paths. A missing file stays
 * in the list, so its creation rebuilds. Package configs are dependencies and stay out.
 */
export function configChain(file = "tsconfig.json") {
  const chain: string[] = [];
  const queue = [resolve(file)];
  while (queue.length && chain.length < 32) {
    const current = queue.shift() as string;
    if (chain.includes(current)) continue;
    chain.push(current);
    let extended: unknown;
    try {
      extended = JSON.parse(stripJsonComments(readFileSync(current, "utf8")))?.extends;
    } catch {
      continue;
    }
    for (const name of Array.isArray(extended) ? extended : [extended]) {
      if (typeof name !== "string" || !(/^\.\.?[\\/]/.test(name) || isAbsolute(name))) continue;
      const next = resolve(dirname(current), name);
      // TypeScript reads ./config from config.json even if a config directory exists.
      const exact = next.endsWith(".json") || isFile(next);
      queue.push(exact ? next : `${next}.json`);
    }
  }
  return chain;
}

/** Find the first located error in `tsc --pretty false` output. Paths are project-relative. */
export function compilerError(diagnostics: string) {
  for (const line of diagnostics.split(/\r?\n/)) {
    const match = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line.trim());
    if (match) {
      const [, file = "", row, column, code, text] = match;
      return {
        file: relative(".", resolve(file)).split(sep).join("/"),
        line: Number(row),
        column: Number(column),
        message: `${code}: ${text}`,
      };
    }
  }
  const general = /^error (TS\d+): (.*)$/m.exec(diagnostics);
  return general ? { message: `${general[1]}: ${general[2]}` } : {};
}

/** Name the first located error of a failed build. With one, `messages` drops the compiler's file lists. */
export function describeBuildFailure({
  diagnostics,
  inputs: _inputs,
  ...failed
}: ReturnType<typeof failure>) {
  const located = compilerError(diagnostics);
  return {
    failure: {
      ...failed,
      ...(located.file
        ? {
            reason: `TypeScript compilation failed in ${located.file}:${located.line}:${located.column}.`,
            nextStep: "Fix the error and retry.",
          }
        : {}),
      ...located,
    },
    // Without a located error, any line can be the only useful one.
    messages: located.file
      ? diagnostics
          .split(/\r?\n/)
          .filter(line => line.trim() && !line.startsWith("TSFILE: ") && !isAbsolute(line))
          .join("\n")
      : diagnostics,
  };
}
