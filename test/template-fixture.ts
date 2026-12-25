import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { npm } from "./guide-npm.ts";
import { installPackage } from "./package-fixture.ts";

/** Export with extra imports. Embed the supported modules and refuse the others without a new file. */
function checkImports(cwd: string) {
  const target = join(cwd, "dist/play.html");
  // A preload that writes to stdout must not reach the list of imports.
  const preload = "--import=data:text/javascript,console.log(1)";
  const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} ${preload}` };
  const run = () =>
    spawnSync(process.execPath, ["export.mjs"], { cwd, encoding: "utf8", env, timeout: 30000 });
  const sources = Object.fromEntries(
    ["game.ts", "client.ts"].map(name => [name, readFileSync(join(cwd, name), "utf8")]),
  );
  const add = (name: string, code: string) => writeFileSync(join(cwd, name), code + "\n" + sources[name]);
  add(
    "game.ts",
    'import { createRandom } from "simwren/random";\nexport const lucky = createRandom(7).next();',
  );
  add(
    "client.ts",
    `import {
  // A comment, "quotes" and a second line do not hide an import.
  tone,
} from "simwren/audio";
/*
import { missing } from "./missing.ts";
*/
// A comment about import(name) is not an import.
export const sound = [tone, () => [import("simwren/input"), import("simwren/random")]];`,
  );
  // This value must not end the import map element early.
  const html = join(cwd, "index.html");
  const page = readFileSync(html, "utf8");
  const odd = "data:text/javascript,/*<\\/script>*/";
  const marked = page.replace('"imports":{', `"imports":{"odd": "${odd}",`);
  assert.notEqual(marked, page);
  writeFileSync(html, marked);
  const good = run();
  writeFileSync(html, page);
  assert.equal(good.status, 0, good.stderr);
  const saved = readFileSync(target, "utf8");
  const { imports } = JSON.parse(saved.match(/<script type="importmap">(.*?)<\/script>/)?.[1] ?? "{}");
  // The unused map entries and the root URLs are gone.
  assert.equal(imports.odd, "data:text/javascript,/*</script>*/");
  delete imports.odd;
  assert.deepEqual(Object.keys(imports).sort(), [
    "play:/game.js",
    "simwren/audio",
    "simwren/client",
    "simwren/input",
    "simwren/random",
  ]);
  for (const url of Object.values(imports)) assert.match(String(url), /^data:text\/javascript;base64,/);

  // The file holds the game's own modules under fixed names, with one copy of a shared or cyclic module.
  mkdirSync(join(cwd, "rules"));
  writeFileSync(join(cwd, "rules/art.ts"), 'export { extra } from "../extra.ts";\nexport const art = 1;\n');
  writeFileSync(
    join(cwd, "extra.ts"),
    'import { art } from "./rules/art.ts";\nexport { physicsUnit } from "simwren/physics";\nexport const extra = () => art;\n',
  );
  add("game.ts", 'export { art } from "./rules/art.ts";');
  add("client.ts", 'import { game } from "./game.ts";\nexport { art } from "./rules/art.ts";\nvoid game;');
  const split = run();
  assert.equal(split.status, 0, split.stderr);
  const names = JSON.parse(
    readFileSync(target, "utf8").match(/<script type="importmap">(.*?)<\/script>/)?.[1] ?? "{}",
  ).imports;
  assert.deepEqual(Object.keys(names).sort(), [
    "play:/extra.js",
    "play:/game.js",
    "play:/rules/art.js",
    "simwren/client",
    "simwren/physics",
  ]);
  writeFileSync(target, saved);

  writeFileSync(join(cwd, "art.ts"), "export const art = 1;\n");
  writeFileSync(join(cwd, "save.ts"), 'export { platform } from "node:os";\n');
  const refused = [
    ["client.ts", 'export { default as project } from "./simwren.ts";', "./simwren.js"],
    ["client.ts", 'export const later = () => import("./art.ts");', "./art.js"],
    ["client.ts", 'export const both = () => [import("simwren/input"), import("./art.ts")];', "./art.js"],
    ["client.ts", '// @ts-ignore\nimport "simwren/missing";', "simwren/missing"],
    ["client.ts", '// @ts-ignore\nimport "simwren/package.json";', "simwren/package.json"],
    ["client.ts", "export const load = (name: string) => import(name);", "import("],
    ["client.ts", 'export * as assets from "simwren/assets";', "simwren/assets"],
    ["game.ts", 'export { platform } from "node:os";', "node:os"],
    ["game.ts", 'export * as layout from "simwren/layout";', "simwren/layout"],
    ["game.ts", 'export * as client from "simwren/client";', "simwren/client"],
  ] as const;
  for (const [name, code, specifier] of refused) {
    for (const [file, source] of Object.entries(sources)) writeFileSync(join(cwd, file), source);
    add(name, code);
    const { status, stderr } = run();
    assert.equal(status, 1, code);
    const line = stderr.split("\n").find(line => line.startsWith("Error: Cannot export the import"));
    assert(line?.includes(`"${specifier}`) && line.includes(`in ${name}.`), `${code}\n${stderr}`);
    assert.doesNotMatch(stderr, /^\s+at /m, code);
    assert.equal(readFileSync(target, "utf8"), saved, code);
  }
  for (const [file, source] of Object.entries(sources)) writeFileSync(join(cwd, file), source);
  add("client.ts", 'export { platform } from "./save.ts";');
  assert.match(run().stderr, /Error: Cannot export the import "node:os" in save\.ts\./);
  // The compiler names the line, so a stack of the script would only hide it.
  add("client.ts", 'const wrong: number = "text";');
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /client\.ts.*TS2322/);
  assert.equal(
    failed.stderr,
    "Error: TypeScript compilation failed. Correct the errors above, then export again.\n",
  );
  assert.equal(readFileSync(target, "utf8"), saved);
  assert.deepEqual(
    readdirSync(join(cwd, "dist")).filter(name => name.startsWith(".export-")),
    [],
  );
}

export function testTemplates(losses: Record<string, string[]>) {
  test(`installed templates compile, play and export: ${Object.keys(losses).join(", ")}`, t => {
    const { directory } = installPackage(t);
    const bin = join(directory, "node_modules/.bin/simwren");
    for (const [genre, loss] of Object.entries(losses)) {
      const cwd = join(directory, genre);
      execFileSync(bin, ["create", cwd, "--template", genre], { cwd: directory });
      npm(
        cwd,
        "install",
        "--no-save",
        resolve("node_modules/typescript"),
        resolve("node_modules/@types/node"),
      );
      const options = { cwd, encoding: "utf8", timeout: 30000 } as const;
      const check = JSON.parse(execFileSync(bin, ["check", "--json"], options));
      assert.equal(check.repeatable, true);
      assert.equal(check.report.result, "won");
      assert.deepEqual(JSON.parse(execFileSync(bin, ["playtest", "--json"], options)), check);
      // The project lists every move, so fuzz reaches those that the solution leaves out.
      const { commands } = JSON.parse(execFileSync(bin, ["fuzz", "--json"], options));
      for (const move of [...loss, "reset"]) assert(commands[move].accepted > 0, `${genre}: ${move}`);
      const target = join(cwd, "dist/play.html");
      const original = join(cwd, "previous.html");
      writeFileSync(original, "previous");
      linkSync(original, target);
      const html = join(cwd, "index.html");
      writeFileSync(html, readFileSync(html, "utf8").replace("</body>", "</BODY>"));
      execFileSync(process.execPath, ["export.mjs"], options);
      assert.equal(readFileSync(original, "utf8"), "previous");
      if (genre === "platformer") {
        const saved = readFileSync(target);
        renameSync(join(cwd, "client.ts"), join(cwd, "scene.ts"));
        assert.notEqual(spawnSync(process.execPath, ["export.mjs"], options).status, 0);
        assert.deepEqual(readFileSync(target), saved);
      }
      const standalone = readFileSync(join(cwd, "dist/play.html"), "utf8");
      assert.match(standalone, /data:text\/javascript;base64,/);
      assert.doesNotMatch(standalone, /\/client\.js|\/simwren-client\.js|\{\{/);
      assert.match(standalone, /MIT License/);
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
      import assert from "node:assert/strict";
      import {game} from "./dist/game.js";
      for (const invalid of [null,{},["reset"],"cheat",42]) assert(!game.accepts(invalid));
      let state=game.initial();
      for (const move of ${JSON.stringify(loss)}) {
        assert(game.accepts(move));
        const previous=structuredClone(state);
        const next=game.step(state,[move]);
        assert.deepEqual(state,previous);
        assert.notEqual(state,next);
        state=next;
      }
      assert.equal(state.result,"lost");
      assert.deepEqual(game.step(state,[null]),state);
      assert.deepEqual(game.step(state,["reset"]),game.initial());
    `,
        ],
        options,
      );
      if (genre === "platformer") {
        // The failed export above left client.ts under the name scene.ts.
        renameSync(join(cwd, "scene.ts"), join(cwd, "client.ts"));
        checkImports(cwd);
      }
    }
  });
}
