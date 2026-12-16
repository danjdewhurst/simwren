import { copyFile, lstat, mkdir, open, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { AssetListError, assetLimits, assetListFile, noFollow, readAssetList } from "../src/server/assets.ts";

/** Assemble a closed Docker context. No project directory, .env, npm config or traces. */
export async function stageProject(temp: string) {
  const context = join(temp, "context");
  const app = join(context, "app");
  const sdk = fileURLToPath(new URL("../../../", import.meta.resolve("simwren/server")));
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
  for (const file of ["index.html", "client.js", "game.js", "simwren.js"]) {
    const source = file === "index.html" ? file : join("dist", file);
    await copy(source, join(app, "dist/live", file));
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
// An import or re-export statement at the start of a line, or a side-effect import. Comments and strings do not match.
const staticImport =
  /^[ \t]*(?:import|export)\b[\w$*{},\s]*?\bfrom\s*(["'])([^"'\n]*)\1|^[ \t]*import\s*(["'])([^"'\n]*)\3/gm;
// Relative module references that the walk does not follow.
const dynamicReference =
  /\bimport\s*\(\s*(["'])(\.\.?\/[^"'\n]*\.js)\1|\bnew\s+URL\s*\(\s*(["'])(\.\.?\/[^"'\n]*\.js)\3\s*,\s*import\.meta\.url\b|\bimport\.meta\.resolve\s*\(\s*(["'])(\.\.?\/[^"'\n]*\.js)\5/g;

/**
 * List the compiled SDK modules that the image can load: each public entry in package.json exports, the image
 * entry points, the lobby script that the host serves by URL, and every module they import by a relative path.
 * A staged module can import only these modules, Node built-ins and ws. A dynamic import, import.meta.resolve or
 * new URL(..., import.meta.url) to a relative module must name a staged file.
 */
export async function runtimeFiles(sdk: string) {
  const { exports } = JSON.parse(await readFile(join(sdk, "package.json"), "utf8"));
  if (!exports || typeof exports !== "object" || Array.isArray(exports))
    throw new StageImportError("package.json exports must map each public entry to an object.");
  const files = ["dist/deploy/project.js", "dist/deploy/control.js", "dist/src/client/lobby.js"];
  for (const [name, entry] of Object.entries(exports as Record<string, { import?: unknown }>)) {
    if (name === "./package.json") continue;
    const target = entry && typeof entry === "object" ? entry.import : undefined;
    const file = typeof target === "string" ? posix.normalize(target) : "";
    if (!sdkModule.test(file))
      throw new StageImportError(
        `package.json exports "${name}" must give an import path to a dist/src or dist/deploy .js module.`,
      );
    if (!files.includes(file)) files.push(file);
  }
  const references: [string, string][] = [];
  // The loop also visits the imports that it appends.
  for (const file of files) {
    const source = await readFile(join(sdk, file), "utf8");
    for (const [, , from, , bare] of source.matchAll(staticImport)) {
      const specifier = from ?? bare ?? "";
      if (!/^\.\.?\//.test(specifier)) {
        if (specifier === "ws" || specifier.startsWith("node:")) continue;
        throw new StageImportError(
          `${file} imports ${specifier}. The image has only the SDK, ws and Node built-ins.`,
        );
      }
      const target = posix.join(posix.dirname(file), specifier);
      if (!sdkModule.test(target))
        throw new StageImportError(`${file} imports ${target} outside the SDK modules.`);
      if (!files.includes(target)) files.push(target);
    }
    for (const match of source.matchAll(dynamicReference)) {
      references.push([file, posix.join(posix.dirname(file), match[2] ?? match[4] ?? match[6] ?? "")]);
    }
  }
  for (const [file, target] of references) {
    if (!files.includes(target))
      throw new StageImportError(
        `${file} refers to ${target} outside an import statement, and the image does not stage it. Import it statically.`,
      );
  }
  return files.sort();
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
