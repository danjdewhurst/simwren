import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";

export const config = {
  compilerOptions: {
    target: "ES2023",
    module: "NodeNext",
    types: ["node"],
    strict: true,
    rewriteRelativeImportExtensions: true,
    outDir: "dist",
    // Library checks quadruple each compile. The package tests keep one full check of the published types.
    skipLibCheck: true,
  },
};
export const html = `<script type="importmap">{"imports":{"simwren/client":"/simwren-client.js"}}</script>
<script type="module" src="/client.js"></script>`;
export const client = `import { connect } from "simwren/client";
connect<string, number>(snapshot => document.body.textContent = snapshot.state, () => {});`;
export const game = readFileSync("test/consumer/game.ts", "utf8");
export const entry = `console.log("project loaded");\n${readFileSync("test/consumer/simwren.ts", "utf8")}`;

/** A standalone game directory with the packed SDK files and offline links to dependencies. */
export function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "simwren dev "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = (name: string) => join(cwd, name);
  const write = (name: string, text: string) => writeFileSync(file(name), text);

  // Install only files from the package allowlist, with offline links to npm ci dependencies.
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const sdk = file("node_modules/simwren");
  for (const path of ["package.json", ...manifest.files]) cpSync(path, join(sdk, path), { recursive: true });
  mkdirSync(file("node_modules/@types"));
  for (const name of ["typescript", ...Object.keys(manifest.dependencies)]) {
    symlinkSync(resolve("node_modules", name), file(`node_modules/${name}`), "junction");
  }
  const bin = join(sdk, manifest.bin.simwren);
  write("package.json", '{"type":"module","private":true}');
  write("tsconfig.json", JSON.stringify(config));
  write("simwren.ts", entry);
  write("game.ts", game);
  write("client.ts", client);
  write("index.html", html);

  function run(args: string[], status = 0) {
    const child = spawnSync(process.execPath, [bin, ...args, "--json"], {
      cwd,
      encoding: "utf8",
      timeout: 45_000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, status, child.stderr);
    const result = JSON.parse(child.stdout);
    assert.equal(result.ok, status === 0);
    if (status) assert(result.nextStep && child.stderr.includes(result.nextStep));
    return { result, stderr: child.stderr };
  }
  return { cwd, file, write, bin, run };
}
