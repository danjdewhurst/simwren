import assert from "node:assert/strict";
import test from "node:test";
import { catalogue, search } from "../examples/marketplace/catalogue.ts";
import { install, key, plan, source, validate } from "../examples/marketplace/library.ts";
import { parseCalendar } from "../src/environment.ts";
import { parseLevel } from "../src/level.ts";
import { importOBJ } from "../src/level3d-core.ts";

function release(id: string, version = 1) {
  const item = catalogue.find(r => r.id === id && r.version === version);
  assert.ok(item);
  return item;
}
function shelf() {
  const data = new Map<string, string>();
  return {
    getItem: (id: string) => data.get(id) ?? null,
    setItem: (id: string, raw: string) => data.set(id, raw),
    removeItem: (id: string) => data.delete(id),
  };
}
test("search matches multiple terms across fields and samples pass engine readers", async () => {
  assert.deepEqual(search("  WIND mit SIMWREN "), [release("mist")]);
  assert.deepEqual(search("unknown"), []);
  for (const item of catalogue) {
    if (item.withdrawn) continue;
    const content = await validate(item, source(item));
    switch (item.kind) {
      case "Environment":
        parseCalendar(JSON.parse(content));
        break;
      case "Template":
        parseLevel(JSON.parse(content));
        break;
      case "Model":
        importOBJ(content, item.id, "#abcdef");
        break;
      case "Script":
        assert.match(item.file, /\.txt$/);
        assert.match(content, /function pulse/);
        break;
    }
  }
});

test("install, update and roll back preserve the exact archive and isolate scripts", async () => {
  const db = shelf();
  const first = release("summit"),
    second = release("summit", 2),
    script = release("pulse");
  await install(db, script, null);
  const read = () => db.getItem(key(first.id));
  for (const [item, operation] of [
    [first, "Install"],
    [second, "Update"],
    [first, "Roll back"],
  ] as const) {
    assert.equal(plan(item, read()), operation);
    await install(db, item, read());
    assert.equal(read(), source(item));
    assert.equal(plan(item, read()), "Installed");
  }
  db.removeItem(key(first.id));
  assert.equal(read(), null);
  assert.equal(db.getItem(key(script.id)), source(script));
});

test("tampering, revocation, incompatible runtimes and stale or unknown copies fail closed", async () => {
  const db = shelf(),
    item = release("summit"),
    slot = key(item.id);
  await assert.rejects(install(db, item, null, source(item).replace("peak.obj", "evil.txt")), /hash/);
  await assert.rejects(install(db, release("legacy"), null), /withdrawn/);
  await assert.rejects(validate(item, source(item), "0.2.0"), /Requires/);
  assert.equal(db.getItem(slot), null);
  db.setItem(slot, "unknown");
  assert.equal(plan(item, "unknown"), "Conflict");
  await assert.rejects(install(db, item, "unknown"), /conflict/);
  await assert.rejects(install(db, item, null), /conflict/);
  assert.equal(db.getItem(slot), "unknown");
});

test("archive bytes distinguish every release of the same pack", () => {
  const identities = catalogue.map(item => JSON.stringify([item.id, source(item)]));
  assert.equal(new Set(identities).size, identities.length);
});
