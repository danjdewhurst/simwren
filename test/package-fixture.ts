import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { npm } from "./guide-npm.ts";

export function installPackage(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "simwren consumer "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  // npm test has already built the package. Avoid a second compiler writing to dist during parallel tests.
  const [archive] = JSON.parse(npm(process.cwd(), "pack", "--pack-destination", directory, "--json"));
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  // Resolve all dependencies from npm ci, including when the runner has no registry cache.
  npm(
    directory,
    "install",
    join(directory, archive.filename),
    ...Object.keys(manifest.dependencies).map(name => resolve("node_modules", name)),
  );
  return { directory, manifest, archive };
}
