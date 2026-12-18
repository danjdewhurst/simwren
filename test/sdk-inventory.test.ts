import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { API } from "typescript/unstable/sync";

function publicNames() {
  const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
    exports: Record<string, { types: string; import: string } | string>;
  };
  const api = new API();
  try {
    const [project] = api
      .updateSnapshot({ openProjects: [resolve("test/sdk-inventory.json")] })
      .getProjects();
    assert(project);
    const { program, checker } = project;
    function names(file: string) {
      const source = program.getSourceFile(resolve(file));
      assert(source, file);
      const symbol = checker.getSymbolAtLocation(source);
      assert(symbol, file);
      return checker.getExportsOfModule(symbol).map(item => item.name);
    }
    return Object.entries(manifest.exports)
      .sort()
      .map(([key, entry]) => {
        const path = key.replace(/^\./, "simwren");
        if (typeof entry === "string") {
          assert.equal(entry, "./package.json");
          return [path, "default"];
        }
        assert.equal(entry.import, entry.types.replace(/\.d\.ts$/, ".js"));
        const symbols = names(entry.types);
        assert(symbols.length, path);
        return [path, [...symbols].sort().join(", ")];
      });
  } finally {
    api.close();
  }
}

function inventoryRows(guide: string) {
  return guide
    .split(/\r?\n/)
    .filter(line => line.startsWith("| `simwren"))
    .map(line => {
      const match = /^\| `(simwren[^`]*)` \| (stable|experimental|internal) \| (.+) \|$/.exec(line);
      assert(match, line);
      return [match[1], match[3]];
    });
}

test("the inventory accepts Windows line endings", () => {
  assert.deepEqual(inventoryRows("| `simwren/client` | stable | connect |\r\n"), [
    ["simwren/client", "connect"],
  ]);
});

test("the release guide classifies every SDK entry point and symbol", () => {
  const rows = inventoryRows(readFileSync("docs/release.md", "utf8"));
  assert.deepEqual(rows, publicNames(), "Update the SDK inventory in docs/release.md");
});
