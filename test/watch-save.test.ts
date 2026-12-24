import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { host, revision } from "./watch-fixture.ts";

test("a save after the compile and before the import never runs unchecked sources", {
  timeout: 60000,
}, async t => {
  let saved = false;
  const { write, until, loaded, watch } = await host(t, {
    compiled() {
      // The editor saves a type error after tsc read the earlier source.
      if (saved) return;
      saved = true;
      write("simwren.ts", `const unchecked: number = "x";\n${revision("unchecked")}`);
    },
  });
  write("simwren.ts", revision("2"));
  const failed = await until(status => !status.building && !status.build.ok);
  assert.equal(failed.generation, 1);
  assert.equal(failed.build.ok, false);
  assert.equal(failed.build.file, "simwren.ts");
  assert(failed.attempt >= 3, `attempt ${failed.attempt}`);
  assert(!loaded.includes("unchecked"), loaded.join());
  write("simwren.ts", revision("3"));
  const fixed = await until(status => status.generation === 2);
  assert.equal(fixed.build.ok, true);
  assert.deepEqual(loaded, ["1", "3"]);
  assert.equal(watch.status().generation, 2);
});

test("an edit during import discards the stale room before publication", { timeout: 30000 }, async t => {
  let first = true;
  const { load, loaded, write, reports, until, settle } = await host(t, {
    async load(key) {
      const candidate = await load(key);
      if (first) {
        first = false;
        write("simwren.ts", revision("3"));
        // Let the file event reach the watcher before the debounce timer fires.
        await delay(30);
      }
      return candidate;
    },
  });
  write("simwren.ts", revision("2"));
  await until(status => status.generation === 2);
  assert.equal((await settle()).generation, 2);
  assert.deepEqual(loaded, ["1", "2", "3"]);
  // This project has no client modules.
  const client = { modules: new Map(), warnings: [] };
  assert.deepEqual(reports, [{ ok: true, generation: 2, client }]);
});
