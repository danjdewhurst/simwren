import assert from "node:assert/strict";
import test from "node:test";
import { enablePlugin, type Plugin, PluginError } from "../src/plugins.ts";
import { enableUsage } from "../examples/studio/model-usage.ts";

const request = { id: "counter", version: "1.0.0", capability: "studio.inspect" } as const;
const manifest = { ...request, api: 1 } as const;

function fails(code: PluginError["code"], cause?: unknown) {
  return (error: unknown) => error instanceof PluginError && error.code === code && error.cause === cause;
}

test("reject missing, ambiguous, incompatible and unauthorized plugins before activation", () => {
  let calls = 0;
  const plugin: Plugin<number, number> = {
    manifest,
    activate() {
      calls++;
      return { run: value => value };
    },
  };
  assert.throws(() => enablePlugin(request, []), fails("unavailable"));
  assert.throws(() => enablePlugin(request, [plugin, plugin]), fails("ambiguous"));
  assert.throws(() => enablePlugin({ ...request, id: "../file" }, [plugin]), fails("invalid"));
  assert.throws(() => enablePlugin({ ...request, version: "latest" }, [plugin]), fails("invalid"));
  assert.throws(() => enablePlugin({ ...request, version: "1.0.1" }, [plugin]), fails("incompatible"));
  assert.throws(
    () => enablePlugin(request, [{ ...plugin, manifest: { ...manifest, api: 2 as 1 } }]),
    fails("incompatible"),
  );
  assert.throws(() => enablePlugin({ ...request, capability: "game.step" }, [plugin]), fails("denied"));
  assert.equal(calls, 0);
});

test("activation errors preserve their cause and permit a clean retry", () => {
  const cause = new Error("init");
  const plugin: Plugin<number, number> = {
    manifest,
    activate() {
      throw cause;
    },
  };
  assert.throws(() => enablePlugin(request, [plugin]), fails("activation", cause));
  const active = enablePlugin(request, [{ manifest, activate: () => ({ run: (n: number) => n + 1 }) }]);
  assert.equal(active.run(1), 2);
  active.unload();
  assert.throws(() => active.run(1), fails("unloaded"));
});

test("unload revokes retained handlers before disposal, even if cleanup fails", () => {
  const cause = new Error("hook");
  let calls = 0;
  const active = enablePlugin(request, [
    {
      manifest,
      activate: () => ({
        run() {
          throw cause;
        },
        dispose() {
          calls++;
          throw cause;
        },
      }),
    },
  ]);
  const { run, unload } = active;
  assert.throws(() => run(null), fails("execution", cause));
  assert.throws(unload, fails("disposal", cause));
  unload();
  assert.equal(calls, 1);
  assert.throws(() => run(null), fails("unloaded"));
});

test("Studio counts distinct models separately from placements and refreshes on a new level", () => {
  const inspector = enableUsage();
  assert.equal(
    inspector.run({ models: 3, placements: ["oak", "oak", "pine"] }),
    "2 of 3 models in this level · 3 placements",
  );
  assert.equal(inspector.run({ models: 3, placements: [] }), "0 of 3 models in this level · 0 placements");
  inspector.unload();
});
