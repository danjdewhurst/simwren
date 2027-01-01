import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// Hosts cache assets at startup. Never expose TypeScript's intermediate browser entries,
// even when the Docker build and npm pack compile the checkout at the same time.
let compiler;
let cancelled = false;
function stop() {
  cancelled = true;
  compiler?.kill();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

mkdirSync("dist", { recursive: true });
const stage = mkdtempSync("dist/.build-");

function filesIn(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile())
    .map(file => join(file.parentPath, file.name));
}

function bundleModules() {
  return build({
    // The browser loads each of these as one file, so its imports cannot meet a game file of the same name.
    // The arcade exporter embeds only modules without imports.
    entryPoints: ["src/client/ui.ts", "src/environment.ts", "src/physics.ts"],
    outbase: "src",
    outdir: join(stage, "src"),
    bundle: true,
    format: "esm",
    target: "es2023",
    write: false,
  });
}

function minifyThree() {
  // Players download Three.js before the first frame, and the package has no minified files.
  const three = dirname(fileURLToPath(import.meta.resolve("three")));
  const addons = [
    "exporters/GLTFExporter",
    "loaders/GLTFLoader",
    "utils/BufferGeometryUtils",
    "utils/SkeletonUtils",
  ];
  return build({
    entryPoints: Object.fromEntries([
      ...["three.core", "three.module"].map(name => [name, join(three, name + ".js")]),
      ...addons.map(name => ["addons/" + name, join(three, "../examples/jsm", name + ".js")]),
    ]),
    outdir: join(stage, "three"),
    target: "es2023",
    minify: true,
    write: false,
  });
}

try {
  // The bundles come straight from the sources, so they do not wait for the compiler.
  const bundles = Promise.all([bundleModules(), minifyThree()]);
  // Report a compiler error first.
  bundles.catch(() => {});
  // The static job checks the full project. Test shards run tests directly from source.
  const project = process.argv.includes("--shard") ? ["--project", "tsconfig.shard.json"] : [];
  compiler = spawn(process.execPath, ["node_modules/typescript/bin/tsc", ...project, "--outDir", stage], {
    stdio: "inherit",
  });
  const [code] = await once(compiler, "close");
  compiler = undefined;
  if (cancelled || code !== 0) throw new Error("Checkout compilation stopped.");
  // Replace the compiled entries with their bundles.
  for (const { path, contents } of (await bundles).flatMap(({ outputFiles }) => outputFiles)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }

  if (cancelled) throw new Error("Checkout build cancelled.");

  // Studio prepends this exact runtime to every Play archive. Ship only its fingerprint.
  const { runtime } = await import(pathToFileURL(join(stage, "examples/studio/runtime.js")).href);
  const prefix = new Uint8Array(runtime(stage));
  writeFileSync(join(stage, "studio-runtime.json"), JSON.stringify({
    size: prefix.length, hash: createHash("sha256").update(prefix).digest("hex"),
  }));

  // The compiler makes new files. A game that links to this checkout runs its commands from here.
  const { bin } = JSON.parse(readFileSync("package.json", "utf8"));
  for (const file of Object.values(bin)) chmodSync(join(stage, relative("dist", file)), 0o755);

  // Publish each complete file on the same filesystem. Other builds have their own stage.
  const built = new Set();
  for (const source of filesIn(stage)) {
    const target = join("dist", relative(stage, source));
    mkdirSync(dirname(target), { recursive: true });
    renameSync(source, target);
    built.add(target);
  }
  // npm packs these directories whole. Remove the output of modules that no longer exist.
  // Never delete through a link, because its files belong to another folder.
  const owned = path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
  const packed = owned("dist") ? ["dist/src", "dist/deploy"].filter(owned) : [];
  for (const file of packed.flatMap(filesIn)) if (!built.has(file)) rmSync(file, { force: true });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
