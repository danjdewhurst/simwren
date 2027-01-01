import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

// The guide tells authors to copy these files into a game and to change only these type imports.
const modules = {
  combat: { entry: "createCombat", imports: ["./game.ts", "./world3d.ts"] },
  "fair-play": { entry: "createFairPlay", imports: [] },
  host: { entry: "createMatchHost", imports: [] },
  inventory: { entry: "createInventory", imports: [] },
  matchmaking: { entry: "createMatchmaker", imports: [] },
  rpg: { entry: "createRpg", imports: [] },
};
const guide = readFileSync("docs/release.md", "utf8");

for (const [name, { entry, imports }] of Object.entries(modules))
  test(`an author can copy the deprecated ${name} module into a game`, async t => {
    const source = readFileSync(`src/${name}.ts`, "utf8");
    const found = [...source.matchAll(/^import (type )?.* from "(.+)";$/gm)];
    assert.deepEqual(
      found.map(([, type, path]) => [type, path]),
      imports.map(path => ["type ", path]),
    );
    assert.match(source, new RegExp(`@deprecated .*\\s+\\*/\\nexport function ${entry}\\b`));
    assert(guide.includes(`| \`${name}\` | Copy [\`${name}.ts\`]`));
    const directory = mkdtempSync(join(tmpdir(), "simwren-copy-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const copy = join(directory, `${name}.ts`);
    // A Simwren project uses ES modules.
    writeFileSync(join(directory, "package.json"), '{"type":"module"}');
    writeFileSync(copy, source);
    const copied = await import(pathToFileURL(copy).href);
    assert.equal(typeof copied[entry], "function");
  });

test("each public name of a deprecated module has a notice", () => {
  for (const name of [...Object.keys(modules), "spectators"]) {
    const source = readFileSync(`src/${name}.ts`, "utf8");
    const exported = [...source.matchAll(/^export /gm)].length;
    const marked = [...source.matchAll(/@deprecated Since 0\.4\.3\..*\s+\*\/\nexport /g)].length;
    assert.equal(marked, exported, name);
  }
});
