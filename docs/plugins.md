# Plugin SDK v1

Use `simwren/plugins` to enable a trusted inspector or a deterministic game rule. The SDK has no registry, automatic discovery or extra runtime dependencies. Existing games need no changes.

## Starter

Copy this into a TypeScript module in a game that depends on Simwren. The host chooses the exact version independently of the plugin.

<!-- guide: sdk -->
```ts
import { enablePlugin, type Plugin } from "simwren/plugins";

const count: Plugin<readonly string[], number> = {
  manifest: { id: "unique-models", version: "1.0.0", api: 1, capability: "studio.inspect" },
  activate() {
    return { run: ids => new Set(ids).size };
  },
};

// Call this only after the author enables the extension.
export function enableCount() {
  return enablePlugin(
    { id: "unique-models", version: "1.0.0", capability: "studio.inspect" },
    [count],
  );
}
```

After opt-in, call `const inspector = enableCount()`. A call to `inspector.run(["oak", "oak", "pine"])` returns 2. On disable, call `inspector.unload()` and clear the display.

## Trust and ownership

Review the code and its dependencies **before import**. Modules execute with the privileges of the browser page or Node process. The capability check prevents a host from activating a plugin for the wrong hook. It provides no sandbox. Imports can have side effects even before activation. Never import code named by a project, trace or network message. Keep definitions free of top-level side effects.

The host supplies a local list of compatible input and output types and grants one capability per instance. A call passes its argument by reference. Pass only the data the plugin needs, copy mutable data if necessary, and validate results before use. Keep DOM access, player views, slot assignment and score updates in the host.

- `studio.inspect` takes a projection of editor data and returns a value for display. In Studio, select **Model usage** in the Inspector. The host sends the library size and a new list of model IDs for placements in the active level. It displays the result as text. Select the button again to disable it. The player archive omits the extension and its SDK.
- `game.step` supplies a synchronous rule inside a game's step. The Mirror Dash example reflects validated targets horizontally, checks the new targets and delegates movement and scores to Seed Dash. Create one `enableMirrorDash()` instance per match. Record original commands and the returned `rulesRevision`. Replay with a fresh instance and the same pin. Keep all persistent rule state in JSON game state. Avoid timers, I/O, hidden counters and unseeded randomness.

See the [inspector](https://github.com/danjdewhurst/simwren/blob/main/examples/studio/model-usage.ts) and [game module](https://github.com/danjdewhurst/simwren/blob/main/examples/plugins/game.ts). From a checkout, run `node --test test/plugins.test.ts test/plugin-game.test.ts`.

## Lifecycle and errors

IDs start with a lowercase ASCII letter and contain lowercase letters, digits, dots or hyphens. Versions use three decimal integers without leading zeros. The SDK checks the exact ID and version, API 1 and capability before it calls `activate()`. Supply a synchronous `run(input)` and optional synchronous `dispose()`. Return no value from cleanup. The SDK rejects promises from any hook. If the factory throws, it must release its own resources. If a rejected async factory later resolves, the SDK attempts cleanup at that point. If a factory returns an invalid instance, the SDK calls any valid disposer once and preserves the validation error. Each enable call creates a separate instance.

Branch on `PluginError.code`. Hook failures retain their original `cause`. Keep private diagnostics out of player messages.

| Code | Host action |
| --- | --- |
| `invalid` | Correct the request format or capability. |
| `unavailable`, `ambiguous` | Supply the missing definition or remove duplicate pins. |
| `incompatible`, `denied` | Check the version, API and grant. Never silently substitute a different rule. |
| `activation`, `execution` | Fix the factory or handler. Stop the affected match if a rule fails. |
| `unloaded`, `disposal` | Discard the handle. Check cleanup if it threw. |

Unload revokes the handle before cleanup. Repeated unloads do nothing. To disable a rule, end the match, unload in a `finally` block and start the next match with the base game.

## Migration

For an existing extension, move setup into `activate`, move the calculation into `run` and release resources in `dispose`. Choose one capability and pin its reviewed version in the host. Keep editor imports in the editor entry point.

For an upgrade, change the plugin version and update the host pin together. Port the hooks before changing the API number. For changed rules, update the rules revision and keep the old build for prior traces. Replay saved fixtures against both builds and inspect the first difference before rollout.
