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

test("a malformed instance releases resources without masking the activation error", () => {
  let calls = 0;
  const broken = {
    manifest,
    activate: () => ({
      dispose() {
        calls++;
        throw new Error("cleanup failed");
      },
    }),
  };
  assert.throws(
    // @ts-expect-error Simulate a JavaScript plugin without a run hook.
    () => enablePlugin(request, [broken]),
    (error: unknown) =>
      error instanceof PluginError && error.code === "activation" && error.cause instanceof TypeError,
  );
  assert.equal(calls, 1);
});

test("async cleanup cannot escape as an unhandled rejection", () => {
  const plugin = {
    manifest,
    activate: () => ({
      run: (n: number) => n,
      async dispose() {
        throw new Error("failed");
      },
    }),
  };
  // @ts-expect-error Untyped extensions can still supply asynchronous cleanup.
  const active = enablePlugin(request, [plugin]);
  assert.throws(active.unload, { code: "disposal" });
  assert.throws(() => active.run(1), { code: "unloaded" });
});

test("reject asynchronous factories and handlers from JavaScript plugins", () => {
  assert.throws(
    () =>
      enablePlugin(request, [
        {
          manifest,
          // @ts-expect-error JavaScript factories can return promises.
          async activate() {
            throw new Error("init");
          },
        },
      ]),
    { code: "activation" },
  );
  const active = enablePlugin(request, [
    {
      manifest,
      activate: () => ({
        async run() {
          throw new Error("run");
        },
      }),
    },
  ]);
  assert.throws(() => active.run(null), { code: "execution" });
});

test("dispose a late factory result once after rejecting activation", async () => {
  let calls = 0;
  const late = {
    manifest,
    async activate() {
      return {
        run: (n: number) => n,
        async dispose() {
          calls++;
          throw new Error("late cleanup");
        },
      };
    },
  };
  // @ts-expect-error Simulate a JavaScript factory that resolves after activation fails.
  assert.throws(() => enablePlugin(request, [late]), { code: "activation" });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
});
