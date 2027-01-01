# Character progression

> **Deprecated from 0.4.3.** Version 0.6.0 can remove `simwren/rpg`. See the [replacement](release.md#deprecated-modules).

Use the optional `simwren/rpg` module in deterministic game rules. It has no server imports or runtime dependencies.

<!-- guide: sdk -->
```ts
import { createRpg } from "simwren/rpg";

const rpg = createRpg({
  revision: "hunt-1",
  attributes: { speed: 3 },
  energy: 8,
  thresholds: [5, 15],
  rewards: { trail: 5, summit: 10 },
  skills: {
    swift: { cost: 1, modifiers: { speed: 2 } },
    leap: { cost: 1, requires: ["swift"] },
  },
  abilities: { jump: { cost: 4, cooldown: 2, skill: "leap" } },
});

const start = rpg.initial();
const found = rpg.grant(start, "trail");
if (found) {
  const next = rpg.step(found, { kind: "unlock", id: "swift" });
  if (next) console.log(rpg.stats(next)); // XP 5, level 2, points 0, speed 5
}
```

## Host rules

Compile trusted definitions once. Use nonblank IDs and safe integers. Use positive XP grants and strictly increasing positive cumulative XP thresholds. Each threshold adds one level and one skill point. XP can exceed the last threshold. Skills cost at least one point and require all listed skills. Each unlock adds its signed modifiers once. Omitted prerequisites and modifiers default to none. The sum of absolute values for each attribute and the sum of all rewards must fit safe integers. Invalid ranges, unknown references and prerequisite cycles throw `RangeError`.

Use `rpg.accepts` as the command predicate. Only `{ kind: "use" | "unlock", id: string }` passes. In the game's `legal` callback, select the character by the host slot and call `rpg.legal(character, input)`. Never take the slot, rewards, costs or character from the command. Call `grant` only after game rules confirm an event. Unknown or duplicate rewards return null.

Call `step` once per character per tick, with null for idle. It checks legality again. A rejected action returns null without a tick. Apply game-specific effects only after success. Each use deducts its nonnegative energy cost and blocks that ability for the next `cooldown` ticks (zero permits use next tick). Energy starts at the configured nonnegative value and does not regenerate. An omitted skill permits use from the start. Treat returned data as immutable. Unchanged arrays can share storage with prior states.

## Saves and replay

Save the character through `SaveOptions.progress`. Use `acceptsProgress` for the save predicate and clone validated data into the host slot in `restore`. The predicate checks revision, reward and skill history, available points and active cooldowns. The host records positive-cost ability counts in `paidUses` and checks that they account for all spent energy. Free abilities need no count. It cannot prove that a player earned a reward. Keep the save store under host control. Derive XP, level, points and attributes with `stats`. Change the revision when definitions change the meaning of saved data. Supply a migration for older revisions before deployment or the host will reject those saves.

Run `node examples/rpg/run.ts` from the repository root. The single-slot camp example uses the host save codec in memory with a test profile. Both traces start from the same restored 4 XP. Training gives 6 XP and unlocks level 2. Blade raises power to 5. Shield raises guard to 5. Each branch reports the full trace and the result of `replayTrace` against the restored state. Keep real player traces private.
