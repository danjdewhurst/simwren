import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { config, entry } from "./project-fixture.ts";
import { host } from "./watch-fixture.ts";

const start = process.cwd();

test("after a failed build, the missing module or config file rebuilds when it appears", {
  timeout: 60000,
}, async t => {
  const { write, until, loaded } = await host(t, {}, ({ write, file }) => {
    mkdirSync(file("levels"));
    mkdirSync(file("config"));
    write("config/base.json", JSON.stringify({ compilerOptions: { resolveJsonModule: true } }));
    write("tsconfig.json", JSON.stringify({ ...config, extends: "./config/base.json" }));
  });
  // The import names a level file that does not exist yet.
  write(
    "simwren.ts",
    `import level from "./levels/two.json" with { type: "json" };\n${entry.replace('rulesRevision: "1"', "rulesRevision: level.name")}`,
  );
  const failed = await until(status => !status.building && !status.build.ok);
  assert.match(failed.build.message ?? "", /^TS2307:/);
  write("levels/two.json", '{"name":"two"}');
  const fixed = await until(status => status.generation === 2);
  assert.deepEqual(fixed.changed, ["levels/two.json"]);
  assert.equal(loaded.at(-1), "two");

  // A config that tsconfig.json extends is a build input too.
  write("config/base.json", JSON.stringify({ compilerOptions: { resolveJsonModule: true, noSuch: 1 } }));
  const extended = await until(status => !status.building && !status.build.ok);
  assert.deepEqual(extended.changed, ["config/base.json"]);
  write("config/base.json", JSON.stringify({ compilerOptions: { resolveJsonModule: true } }));
  await until(status => status.generation === 3);
});

test("a new JSON input gets a full checked build before import", { timeout: 30000 }, async t => {
  const { write, until, loaded, file } = await host(t, {}, ({ write }) => {
    write(
      "tsconfig.json",
      JSON.stringify({ ...config, compilerOptions: { ...config.compilerOptions, resolveJsonModule: true } }),
    );
    write("level.json", '{"name":"safe"}');
  });
  // Change the newly imported JSON after tsc reads it but before it reports its file list.
  rmSync(file("node_modules/typescript"));
  mkdirSync(file("node_modules/typescript/bin"), { recursive: true });
  write(
    "node_modules/typescript/bin/tsc",
    `
    import { spawnSync } from "node:child_process";
    import { existsSync, writeFileSync } from "node:fs";
    const result = spawnSync(process.execPath, [${JSON.stringify(resolve(start, "node_modules/typescript/bin/tsc"))}, ...process.argv.slice(2)], { stdio: "inherit" });
    if (!existsSync("updated")) {
      writeFileSync("updated", "");
      writeFileSync("level.json", '{"name":42}');
    }
    process.exitCode = result.status;
  `,
  );
  write(
    "simwren.ts",
    `import level from "./level.json" with { type: "json" };\n${entry.replace('rulesRevision: "1"', "rulesRevision: level.name")}`,
  );
  const result = await until(status => !status.building && status.attempt > 1);
  assert.equal(result.build.ok, false);
  assert.equal(result.build.code, "build");
  assert.deepEqual(loaded, ["1"]);
});
