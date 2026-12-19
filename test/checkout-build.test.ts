import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
