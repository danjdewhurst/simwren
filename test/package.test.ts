import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("a separate game compiles and runs against only the private SDK tarball", t => {
  const directory = mkdtempSync(join(tmpdir(), "simwren consumer "));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(manifest.private, true);
  const options = { encoding: "utf8", timeout: 30000 } as const;
  const npm = (cwd: string, ...args: string[]) => {
    const cli = process.env.npm_execpath;
    const flags = ["--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier"];
    return execFileSync(cli ? process.execPath : "npm", [...(cli ? [cli] : []), ...args, ...flags], {
      ...options,
      cwd,
    });
  };

  // npm test has already built the package. Avoid a second compiler writing to dist during parallel tests.
  const [archive] = JSON.parse(npm(process.cwd(), "pack", "--pack-destination", directory, "--json"));
  assert.deepEqual(
    archive.files.map((file: { path: string }) => file.path).sort(),
    ["README.md", "package.json", ...manifest.files].sort(),
  );
  for (const file of manifest.files) assert.match(file, /^dist\/src\/[\w/-]+\.(js|d\.ts)$/);

  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  for (const name of ["game.ts", "main.ts"]) copyFileSync(join("test/consumer", name), join(directory, name));
  // Resolve all dependencies from npm ci, including when the runner has no registry cache.
  npm(
    directory,
    "install",
    join(directory, archive.filename),
    ...Object.keys(manifest.dependencies).map(name => resolve("node_modules", name)),
  );
  execFileSync(
    process.execPath,
    [
      resolve("node_modules/typescript/bin/tsc"),
      "--ignoreConfig",
      "--rewriteRelativeImportExtensions",
      "--module",
      "NodeNext",
      "--target",
      "ES2023",
      "--strict",
      "--types",
      "node",
      "--skipLibCheck",
      "false",
      "main.ts",
    ],
    { ...options, cwd: directory },
  );
  execFileSync(process.execPath, ["main.js"], { ...options, cwd: directory });
});
