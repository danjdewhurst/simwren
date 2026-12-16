import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { assetLimits, assetListFile, readAssetList } from "../src/server/assets.ts";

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
  const manifest = JSON.parse(await readFile(join(sdk, "package.json"), "utf8"));
  for (const file of [
    "package.json",
    "LICENSE",
    "docs/assets/simwren.svg",
    "deploy/health.json",
    "dist/deploy/config.js",
    "dist/deploy/control.js",
    "dist/deploy/probe.js",
    "dist/deploy/runtime.js",
    "dist/deploy/project.js",
    ...manifest.files.filter((path: string) =>
      /^dist\/src\/(?:(?:client|server|testing)\/[\w-]+|game|level|project|room|server|trace-file)\.js$/.test(
        path,
      ),
    ),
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

// O_NOFOLLOW makes open fail on a link in the final segment. Windows has no such flag.
const noFollow = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/**
 * Copy a checked project file again after readAssetList. The realpath check catches a directory link that
 * changed to point outside the project, and the open handle cannot follow a final link. Hard links stay undetected.
 */
async function copyAsset(source: string, target: string) {
  const base = await realpath(".");
  if (!(await realpath(source)).startsWith(base + sep))
    throw new Error("Expected an asset inside the project.");
  const handle = await open(source, noFollow);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > assetLimits.fileBytes)
      throw new Error("Expected a regular image input.");
    const bytes = await handle.readFile();
    await mkdir(dirname(target), { recursive: true });
    // Two assets can share one file.
    await writeFile(target, bytes);
  } finally {
    await handle.close();
  }
}
