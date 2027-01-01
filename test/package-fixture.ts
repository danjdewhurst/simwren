import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { npm } from "./guide-npm.ts";
import { packageFiles } from "./package-files.ts";
import { link } from "./starter-fixture.ts";

function consumer(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "simwren consumer "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  // Resolve all dependencies from npm ci, including when the runner has no registry cache.
  const dependencies = Object.keys(manifest.dependencies).map(name => resolve("node_modules", name));
  return { directory, manifest, dependencies };
}

export function installPackage(t: TestContext) {
  const { directory, manifest, dependencies } = consumer(t);
  // npm test has already built the package. Avoid a second compiler writing to dist during parallel tests.
  const [archive] = JSON.parse(npm(process.cwd(), "pack", "--pack-destination", directory, "--json"));
  npm(directory, "install", join(directory, archive.filename), ...dependencies);
  return { directory, manifest, archive };
}

/** Link a copy of the packed files without npm. The package test checks that the archive holds the same files. */
export function copyPackage(t: TestContext) {
  const { directory, dependencies } = consumer(t);
  const sdk = join(directory, "sdk");
  for (const file of ["package.json", "LICENSE", "README.md", ...packageFiles()])
    cpSync(file, join(sdk, file));
  link(directory, sdk, ...dependencies);
  return directory;
}
