import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import test from "node:test";

import { client, config, entry, fixture } from "./project-fixture.ts";

test("check and dev refuse stale builds and keep compiler output off stdout", t => {
  const { run, write, file } = fixture(t);
  mkdirSync(file("dist"));
  write("dist/client.js", "stale");
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { ...config.compilerOptions, strict: false, noImplicitAny: false, noCheck: true },
    }),
  );
  write("client.ts", "export function fail(x) { return x; }");
  for (const command of [["check"], ["dev", "--port", "0"]]) {
    const { result, stderr } = run(command, 1);
    assert.equal(result.code, "build");
    assert.match(stderr, /client.ts.*TS7006/);
    assert.doesNotMatch(stderr, /project loaded/);
    assert.equal(readFileSync(file("dist/client.js"), "utf8"), "stale");
  }
  write("client.ts", client);
  write("tsconfig.json", JSON.stringify({ ...config, exclude: ["client.ts"] }));
  assert.match(run(["dev", "--port=0"], 1).result.reason, /client\.ts/);
  mkdirSync(file("src"));
  for (const name of ["client.ts", "game.ts", "simwren.ts"]) cpSync(file(name), file("src/" + name));
  write("simwren.ts", "const x:string=1;\n" + entry);
  write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { ...config.compilerOptions, rootDir: "src" }, include: ["src"] }),
  );
  const nested = run(["check"], 1);
  assert.equal(nested.result.code, "build");
  assert.doesNotMatch(nested.stderr, /project loaded/);
  write("simwren.ts", entry);
  write(
    "tsconfig.json",
    JSON.stringify({
      ...config,
      include: ["*.ts"],
      compilerOptions: { ...config.compilerOptions, noEmit: true },
    }),
  );
  assert.match(run(["check"], 1).result.reason, /dist\/client.js/);
  for (const name of ["client.ts", "game.ts", "simwren.ts", "index.html", "tsconfig.json", "package.json"]) {
    const original = readFileSync(file(name), "utf8");
    rmSync(file(name));
    assert(run(["dev", "--port=0"], 1).result.reason.includes(name));
    write(name, original);
  }
  rmSync(file("node_modules/typescript"));
  assert.match(run(["check"], 1).result.nextStep, /typescript@7/);
  for (const name of ["dev", "check"]) assert.match(run([name, "--help"]).result.help, /--json/);
  for (const value of ["-1", "1.5", "65536", "0x80", "1e2"]) {
    assert.equal(run(["dev", "--port=" + value], 2).result.code, "usage");
  }
  assert.equal(run(["check", "--port=0"], 2).result.code, "usage");
});
