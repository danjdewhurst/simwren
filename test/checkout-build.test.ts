import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";

test("a cancelled checkout build stops the compiler and removes its stage", {
  skip: process.platform === "win32",
  timeout: 10000,
}, async t => {
  const cwd = mkdtempSync("dist/.cancel-");
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  copyFileSync("build.mjs", join(cwd, "build.mjs"));
  const bin = join(cwd, "node_modules/typescript/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "tsc"),
    `
    process.on("SIGTERM", () => { console.log("stopped"); process.exit(0); });
    console.log("ready");
    setTimeout(() => process.exit(1), 4000);
  `,
  );
  const child = spawn(process.execPath, ["build.mjs"], { cwd });
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", data => {
    output += data;
  });
  await once(child.stdout, "data", { signal: t.signal });
  child.kill("SIGTERM");
  const [code] = await closed;
  assert.notEqual(code, 0);
  assert.match(output, /stopped/);
  assert.deepEqual(readdirSync(join(cwd, "dist")), []);
});

test("a checkout build lets a linked game run each command and removes the output of deleted modules", {
  skip: process.platform === "win32",
  timeout: 20000,
}, async t => {
  const cwd = mkdtempSync("dist/.linked-");
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  copyFileSync("build.mjs", join(cwd, "build.mjs"));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  write("package.json", JSON.stringify({ bin: { game: "dist/src/bin.js", tool: "dist/examples/tool.js" } }));
  for (const file of ["src/client/ui.ts", "src/environment.ts", "src/physics.ts"]) write(file, "export {};");
  // Like the real compiler, this one writes files without the permission to execute.
  write(
    "node_modules/typescript/bin/tsc",
    `
    const { mkdirSync, writeFileSync } = require("node:fs");
    const out = process.argv.at(-1);
    mkdirSync(out + "/examples/studio", { recursive: true });
    writeFileSync(out + "/examples/studio/runtime.js", "exports.runtime = () => new ArrayBuffer(0)");
    for (const file of ["src/bin.js", "src/other.js", "examples/tool.js"]) {
      mkdirSync(out + "/" + file.split("/")[0], { recursive: true });
      writeFileSync(out + "/" + file, "", { mode: 0o644 });
    }
  `,
  );
  // npm packs dist/src whole. Other parts of dist can hold files that the build did not make.
  write("dist/src/deleted.js", "");
  write("dist/notes.txt", "");
  // A linked output folder holds the files of another project.
  write("outside/keep.js", "");
  symlinkSync("../outside", join(cwd, "dist/deploy"));
  const build = async () => {
    const [code] = await once(spawn(process.execPath, ["build.mjs"], { cwd, stdio: "inherit" }), "close");
    assert.equal(code, 0);
  };
  await build();
  assert(!existsSync(join(cwd, "dist/src/deleted.js")));
  assert(existsSync(join(cwd, "dist/notes.txt")));
  assert(existsSync(join(cwd, "outside/keep.js")));
  const executable = (file: string) => (statSync(join(cwd, "dist", file)).mode & 0o111) === 0o111;
  assert.deepEqual(["src/bin.js", "src/other.js", "examples/tool.js"].map(executable), [true, false, true]);
  // The whole output folder can be a link too.
  renameSync(join(cwd, "dist"), join(cwd, "project"));
  write("project/src/keep.js", "");
  symlinkSync("project", join(cwd, "dist"));
  await build();
  assert(existsSync(join(cwd, "project/src/keep.js")));
});
