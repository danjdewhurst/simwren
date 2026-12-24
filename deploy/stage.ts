import { spawnSync } from "node:child_process";
import { copyFile, lstat, mkdir, open, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { AssetListError, assetLimits, assetListFile, noFollow, readAssetList } from "../src/server/assets.ts";

/** The server modules of a game: each path relative to dist, with the bytes that the import check read. */
export type ProjectModules = ReadonlyMap<string, Uint8Array>;

const sdkRoot = () => fileURLToPath(new URL("../../../", import.meta.resolve("simwren/server")));

/**
 * Assemble a closed Docker context. No project directory, .env, npm config or traces.
 * `modules` comes from projectModules.
 */
export async function stageProject(temp: string, modules: ProjectModules) {
  const context = join(temp, "context");
  const app = join(context, "app");
  const sdk = sdkRoot();
  const ws = dirname(createRequire(import.meta.url).resolve("ws/package.json"));
  async function copy(source: string, target: string) {
    if (!(await lstat(source)).isFile()) throw new Error("Expected a regular image input.");
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
  }
  await copy(join(sdk, "docker/Dockerfile"), join(context, "Dockerfile"));
  for (const file of [
    "package.json",
    "LICENSE",
    "docs/assets/simwren.svg",
    "deploy/health.json",
    ...(await runtimeFiles(sdk)),
  ]) {
    await copy(join(sdk, file), join(app, file));
  }
  for (const file of [
    "package.json",
    "LICENSE",
    "index.js",
    "wrapper.mjs",
    ...(await readdir(join(ws, "lib"))).filter(name => /^[\w-]+\.js$/.test(name)).map(name => "lib/" + name),
  ]) {
    await copy(join(ws, file), join(app, "node_modules/ws", file));
  }
  // The SDK package at the image root resolves the game's bare simwren imports.
  await copy("index.html", join(app, "dist/live/index.html"));
  await copy("dist/client.js", join(app, "dist/live/client.js"));
  for (const [file, bytes] of modules) {
    const target = join(app, "dist/live", file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  // Copy only the declared asset files. The image host serves them from the same relative paths.
  const assets = readAssetList();
  if (assets.length) await copyAsset(assetListFile, join(app, "dist/live", assetListFile));
  for (const { file } of assets) await copyAsset(file, join(app, "dist/live", file));
  return context;
}

/** The SDK module graph has a file or reference that the deploy stage cannot copy safely. */
export class StageImportError extends Error {
  override name = "StageImportError";
}

const sdkModule = /^dist\/(?:src|deploy)\/[\w/-]+\.js$/;
// An import or re-export statement at the start of a line, or a side-effect import.
const staticImport =
  /^[ \t]*(?:import|export)\b[\w$*{},\s]*?\bfrom\s*(["'])([^"'\n]*)\1|^[ \t]*import\s*(["'])([^"'\n]*)\3/gm;
// Module references outside import statements: import(), import.meta.resolve() and new URL().
const dynamicReference =
  /\b(import|import\.meta\.resolve)\s*\(\s*(["'])([^"'\n]*)\2|\bnew\s+URL\s*\(\s*(["'])(\.\.?\/[^"'\n]*\.js)\4\s*,\s*([\w$.]+)/g;
// Block comments and whole-line comments. A string that holds a comment marker can lose text, which can only hide a
// reference from the walk that a closure check in the package test still loads.
const comments = /\/\*[\s\S]*?\*\/|^[ \t]*\/\/.*$/gm;

/**
 * List the compiled SDK modules that the image can load: each public entry in package.json exports, the image
 * entry points, the lobby script that the host serves by URL, and every module they import by a relative path.
 * A staged module can import only these modules, Node built-ins and ws. A dynamic import or import.meta.resolve
 * can also name a public entry by its package name. A relative module in import(), import.meta.resolve() or
 * new URL(..., import.meta.url) must be staged. A new URL() with another base must name a staged file name.
 */
export async function runtimeFiles(sdk: string) {
  const { name: pkg, exports } = JSON.parse(await readFile(join(sdk, "package.json"), "utf8"));
  if (!exports || typeof exports !== "object" || Array.isArray(exports))
    throw new StageImportError("package.json exports must map each public entry to an object.");
  const files = ["dist/deploy/project.js", "dist/deploy/control.js", "dist/src/client/lobby.js"];
  for (const [name, entry] of Object.entries(exports as Record<string, { import?: unknown } | null>)) {
    // package.json is staged whole, and a null entry blocks a subpath.
    if (name === "./package.json" || entry === null) continue;
    const target = typeof entry === "object" ? entry.import : undefined;
    const file = typeof target === "string" ? posix.normalize(target) : "";
    if (!sdkModule.test(file))
      throw new StageImportError(
        `package.json exports "${name}" must give an import path to a dist/src or dist/deploy .js module.`,
      );
    if (!files.includes(file)) files.push(file);
  }
  const entries = new Set(
    Object.entries(exports as Record<string, unknown>)
      .filter(([, entry]) => entry !== null)
      .map(([name]) => posix.join(pkg ?? "simwren", name)),
  );
  const external = (specifier: string) => specifier === "ws" || specifier.startsWith("node:");
  const references: [string, string, boolean][] = [];
  // The loop also visits the imports that it appends.
  for (const file of files) {
    const source = (await readFile(join(sdk, file), "utf8")).replace(comments, "");
    for (const [, , from, , bare] of source.matchAll(staticImport)) {
      const specifier = from ?? bare ?? "";
      if (!/^\.\.?\//.test(specifier)) {
        if (external(specifier)) continue;
        throw new StageImportError(
          `${file} imports ${specifier}. The image has only the SDK, ws and Node built-ins.`,
        );
      }
      const target = posix.join(posix.dirname(file), specifier);
      if (!sdkModule.test(target))
        throw new StageImportError(`${file} imports ${target} outside the SDK modules.`);
      if (!files.includes(target)) files.push(target);
    }
    for (const [, , , specifier = "", , url, base] of source.matchAll(dynamicReference)) {
      if (url !== undefined) {
        references.push([file, posix.join(posix.dirname(file), url), base === "import.meta.url"]);
      } else if (/^\.\.?\//.test(specifier)) {
        if (specifier.endsWith(".js"))
          references.push([file, posix.join(posix.dirname(file), specifier), true]);
      } else if (!external(specifier) && !entries.has(specifier)) {
        throw new StageImportError(
          `${file} refers to ${specifier}. The image has only the SDK entries, ws and Node built-ins.`,
        );
      }
    }
  }
  for (const [file, target, exact] of references) {
    const staged = exact
      ? files.includes(target)
      : files.some(name => posix.basename(name) === posix.basename(target));
    if (!staged)
      throw new StageImportError(
        `${file} refers to ${target} outside an import statement, and the image does not stage it. Import it statically.`,
      );
  }
  return files.sort();
}

// V8 parses each module and lists its static imports. Nothing links or runs the module.
const importLister = `
import { text } from "node:stream/consumers";
import { SourceTextModule } from "node:vm";
const list = source => {
  try {
    const module = new SourceTextModule(source);
    // Early Node 24 releases have only dependencySpecifiers.
    return { imports: module.moduleRequests?.map(request => request.specifier) ?? module.dependencySpecifiers };
  } catch (error) {
    if (error instanceof SyntaxError) return { error: error.message };
    throw error;
  }
};
console.log(JSON.stringify(JSON.parse(await text(process.stdin)).map(list)));
`;

/** List the static imports of each source in a child process, because the module API of node:vm needs a flag. */
function listImports(sources: string[]): ({ imports: string[] } | { error: string })[] | undefined {
  const { status, stdout } = spawnSync(
    process.execPath,
    ["--experimental-vm-modules", "--no-warnings", "--input-type=module", "-e", importLister],
    {
      input: JSON.stringify(sources),
      encoding: "utf8",
      // A preload from the caller could write to stdout, which carries the result.
      env: { ...process.env, NODE_OPTIONS: "" },
      timeout: 15_000,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  try {
    return status === 0 ? JSON.parse(stdout) : undefined;
  } catch {
    return undefined;
  }
}

/** Read a file in dist without following a link. Return undefined for a link at any level or anything but a file. */
async function readModule(file: string) {
  const path = join(await realpath("."), "dist", file);
  if ((await realpath(path).catch(() => "")) !== path) return undefined;
  const handle = await open(path, noFollow).catch(() => undefined);
  try {
    return (await handle?.stat())?.isFile() ? await handle?.readFile() : undefined;
  } finally {
    await handle?.close();
  }
}

/**
 * Read dist/simwren.js, dist/game.js and every module that their import statements reach by a relative path.
 * `emitted` lists the files that this compile wrote. The walk starts at the server modules, so the browser client
 * stays out of it. A result with code `build` names the first import that the image cannot contain. The walk
 * ignores import(), so a module must be reached by an import statement.
 */
export async function projectModules(emitted: readonly string[]) {
  const failure = (reason: string, nextStep: string) => ({
    ok: false as const,
    code: "build" as const,
    reason,
    nextStep,
  });
  const { name, exports } = JSON.parse(await readFile(join(sdkRoot(), "package.json"), "utf8"));
  const entries = new Set(
    Object.keys(exports)
      .filter(entry => exports[entry] !== null)
      .map(entry => posix.join(name, entry)),
  );
  const compiled = new Set(emitted.map(file => resolve(file)));
  const modules = new Map<string, Uint8Array>();
  // Each round reads the files that the previous round found, with the import that led to each one.
  let found = new Map([
    ["simwren.js", ""],
    ["game.js", ""],
  ]);
  while (found.size) {
    const files = [...found.keys()];
    const sources: string[] = [];
    for (const [file, origin] of found) {
      const bytes = await readModule(file);
      if (!bytes)
        return failure(
          `dist/${file} is not a regular file inside dist.${origin}`,
          "Replace a symbolic link, including dist itself, with the file or folder, then retry.",
        );
      modules.set(file, bytes);
      sources.push(bytes.toString("utf8"));
    }
    const lists = listImports(sources);
    if (!lists)
      return failure(
        `Cannot list the imports of dist/${files.join(", dist/")}.`,
        "Check that Node.js can start a child process with --experimental-vm-modules, then retry.",
      );
    found = new Map();
    for (const [index, list] of lists.entries()) {
      const file = files[index] as string;
      if ("error" in list)
        return failure(
          `Node.js cannot parse dist/${file}: ${list.error}.`,
          'Set "target" to "ES2023" in tsconfig.json and check the module.',
        );
      for (const specifier of list.imports) {
        if (!/^\.\.?\//.test(specifier)) {
          if (specifier === "ws" || isBuiltin(specifier) || entries.has(specifier)) continue;
          return failure(
            `dist/${file} imports ${specifier}. The image has only this game, the SDK, ws and Node built-ins.`,
            "Remove the import, or move the code that you need into a TypeScript file of the game.",
          );
        }
        // Node reads a specifier as a URL, so these characters can name another file.
        if (/[%?#\\\t\r\n]/.test(specifier) || !/\.m?js$/.test(specifier))
          return failure(
            `dist/${file} imports ${specifier}. The image accepts only plain paths to .js and .mjs game modules.`,
            "Move the code or data into a TypeScript file of the game with a plain name.",
          );
        const target = posix.join(posix.dirname(file), specifier);
        if (target.startsWith("../"))
          return failure(
            `dist/${file} imports ${specifier} from outside dist.`,
            "Move the module into the game directory.",
          );
        if (!compiled.has(resolve("dist", target)))
          return failure(
            `dist/${file} imports ${specifier}, but this build did not emit dist/${target}.`,
            "Write the module in TypeScript and include it in tsconfig.json.",
          );
        if (!modules.has(target) && !found.has(target))
          found.set(target, ` dist/${file} imports it as ${specifier}.`);
      }
    }
  }
  return { ok: true as const, modules: modules as ProjectModules };
}

/**
 * Copy a checked project file again after readAssetList. The realpath check catches a directory link that
 * changed to point outside the project, and the open handle cannot follow a final link. Hard links stay undetected.
 */
async function copyAsset(source: string, target: string) {
  const changed = () =>
    new AssetListError(
      `${source} changed after the asset check.`,
      "Keep each declared file as a regular file inside the project during deploy.",
    );
  const limit = source === assetListFile ? 1024 * 1024 : assetLimits.fileBytes;
  const base = await realpath(".");
  const link = await lstat(source).catch(() => undefined);
  const real = await realpath(source).catch(() => "");
  if (!link?.isFile() || !real.startsWith(base + sep)) throw changed();
  const handle = await open(source, noFollow).catch(() => {
    throw changed();
  });
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw changed();
    const bytes = await handle.readFile();
    if (bytes.length > limit) throw changed();
    await mkdir(dirname(target), { recursive: true });
    // Two assets can share one file.
    await writeFile(target, bytes);
  } finally {
    await handle.close();
  }
}
