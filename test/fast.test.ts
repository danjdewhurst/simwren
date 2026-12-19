import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the fast check selects exact files and propagates failures", t => {
  const cwd = mkdtempSync(join(tmpdir(), "simwren fast "));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "test"));
  writeFileSync(join(cwd, "test/pass.test.ts"), 'console.log("selected fixture");');
  writeFileSync(join(cwd, "test/fail.test.ts"), 'throw new Error("intentional failure");');
  function run(...files: string[]) {
    return spawnSync(process.execPath, [fileURLToPath(new URL("./fast.ts", import.meta.url)), ...files], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    });
  }

  const defaults = ["game", "replay", "hosts"];
  for (const name of defaults) {
    writeFileSync(join(cwd, "test", `${name}.test.ts`), `console.log("ran ${name}");`);
  }
  const smoke = run();
  assert.equal(smoke.status, 0, smoke.stdout + smoke.stderr);
  for (const name of defaults) assert(smoke.stdout.includes(`ran ${name}`));

  const pass = run("./test/pass.test.ts");
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.match(pass.stdout, /selected fixture/);
  const fail = run("test/pass.test.ts", "test/fail.test.ts");
  assert.equal(fail.status, 1);
  assert.match(fail.stdout + fail.stderr, /intentional failure/);
  const missing = run("test/pass.test.ts", "test/missing.test.ts");
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /missing\.test\.ts/);
  assert.equal(run("--test-only").status, 2);

  writeFileSync(
    join(cwd, "test/replace.test.ts"),
    `import { renameSync, mkdirSync } from "node:fs";
    renameSync("test/fail.test.ts", "renamed.ts");
    mkdirSync("test/fail.test.ts");`,
  );
  const replaced = run("test/replace.test.ts", "test/fail.test.ts", "test/pass.test.ts");
  assert.equal(replaced.status, 2, replaced.stdout + replaced.stderr);
  assert.match(replaced.stderr, /Invalid test file: test\/fail/);
  assert.doesNotMatch(replaced.stdout, /selected fixture/);
});
