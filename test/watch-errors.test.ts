import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { config, entry } from "./project-fixture.ts";
import { host, revision } from "./watch-fixture.ts";

test("a failed import names the error on stderr only, and an asset failure keeps the room", {
  timeout: 60000,
}, async t => {
  const { write, until, reports } = await host(t);
  write("simwren.ts", `throw new Error("private detail");\n${entry}`);
  const thrown = await until(status => !status.building && !status.build.ok);
  assert.equal(thrown.build.code, "game");
  assert.match(thrown.build.nextStep ?? "", /last successful build keeps running/);
  assert.doesNotMatch(JSON.stringify(thrown), /private detail/);
  const report = reports.find(event => !event.ok && event.code === "game");
  assert(report && !report.ok);
  assert.match(report.diagnostics ?? "", /Error: private detail\nat \.\/simwren\.ts(\?watch-test=\d+)?:1:7/);
  write("simwren.ts", entry);
  await until(status => status.generation === 2);

  write("assets.json", '{"version":1,"assets":[{"name":"x","type":"image","file":"missing.png"}]}');
  const assets = await until(status => !status.building && !status.build.ok);
  assert.equal(assets.build.code, "assets");
  assert.equal(assets.generation, 2);
  write("assets.json", '{"version":1,"assets":[]}');
  const fixed = await until(status => status.generation === 3);
  assert.equal(fixed.build.ok, true);
});

test("declarations that tsc writes inside the project do not start another build", {
  timeout: 60000,
}, async t => {
  const { write, until, settle, file } = await host(t, {}, ({ write }) => {
    write(
      "tsconfig.json",
      JSON.stringify({
        ...config,
        compilerOptions: { ...config.compilerOptions, declaration: true, declarationDir: "types" },
      }),
    );
  });
  assert.equal(readFileSync(file("types/game.d.ts"), "utf8").length > 0, true);
  write("simwren.ts", revision("2"));
  await until(status => status.generation === 2);
  const settled = await settle();
  assert.equal(settled.generation, 2);
  assert.equal(settled.attempt, 2);
});
