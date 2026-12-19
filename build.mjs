import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { build } from "esbuild";

// Hosts cache assets at startup. Never expose TypeScript's intermediate UI entry,
// even when the Docker build and npm pack compile the checkout at the same time.
mkdirSync("dist", { recursive: true });
const stage = mkdtempSync("dist/.build-");
try {
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "--outDir", stage], {
    stdio: "inherit",
  });
  await build({
    entryPoints: ["src/client/ui.ts"],
    outfile: join(stage, "src/client/ui.js"),
    bundle: true,
    format: "esm",
    target: "es2023",
  });

  // Publish each complete file on the same filesystem. Other builds have their own stage.
  for (const file of readdirSync(stage, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const source = join(file.parentPath, file.name);
    const target = join("dist", relative(stage, source));
    mkdirSync(dirname(target), { recursive: true });
    renameSync(source, target);
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
